require("dotenv").config();
const express = require("express"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const bcrypt = require("bcryptjs"), jwt = require("jsonwebtoken");
const { createPayment } = require("./payments");

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ verify: (req, res, buf) => { req.raw = buf; } }));

const hits = new Map();
const limit = max => (req, res, next) => {
  const k = req.ip + req.path, now = Date.now(), a = (hits.get(k) || []).filter(t => now - t < 60000);
  a.push(now); hits.set(k, a);
  a.length > max ? res.status(429).json({ error: "Trop de tentatives, réessayez dans une minute" }) : next();
};

// --- Stockage JSON simple (passez à PostgreSQL quand le site grandit) ---
const DB_FILE = path.join(__dirname, "db.json");
const db = fs.existsSync(DB_FILE) ? JSON.parse(fs.readFileSync(DB_FILE, "utf8"))
  : { users: [], coupons: [], purchases: [], payments: [] };
const save = () => fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
const uid = () => crypto.randomUUID();

// --- Offres (prix en FCFA) : tier = catégorie de coupon, n = nombre de coupons ---
const OFFERS = [
  { id: "s",  title: "Cote 2 à 10",        tier: "s",  n: 1, price: 2000 },
  { id: "m",  title: "Cote 11 à 20",       tier: "m",  n: 1, price: 2250 },
  { id: "l",  title: "Cote 24 et plus",    tier: "l",  n: 1, price: 2500 },
  { id: "p7", title: "Pack hebdomadaire",  tier: "d2", n: 7, price: 10000, perDay: true },
  { id: "pg", title: "Pack gros lot",      tier: "l",  n: 3, price: 6500 }
];
const TOPUPS = [2000, 5000, 10000, 20000];

// --- Authentification ---
const SECRET = process.env.JWT_SECRET;
if (!SECRET) { console.error("JWT_SECRET manquant (.env)"); process.exit(1); }
const auth = (req, res, next) => {
  try {
    const t = (req.headers.authorization || "").replace("Bearer ", "");
    req.user = db.users.find(u => u.id === jwt.verify(t, SECRET).id);
    if (!req.user) throw 0;
    next();
  } catch { res.status(401).json({ error: "Non connecté" }); }
};
const admin = (req, res, next) => {
  const expected = Buffer.from((process.env.ADMIN_KEY || "").trim());
  if (!expected.length) return res.status(403).json({ error: "ADMIN_KEY n'est pas définie sur le serveur (Render > Environment)" });
  const given = Buffer.from(String(req.headers["x-admin-key"] || "").trim());
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected))
    return res.status(403).json({ error: "Clé admin incorrecte" });
  next();
};
const token = u => jwt.sign({ id: u.id }, SECRET, { expiresIn: "30d" });

app.post("/api/register", limit(10), async (req, res) => {
  const { phone, password } = req.body || {};
  if (!phone || !password || password.length < 6) return res.status(400).json({ error: "Téléphone et mot de passe (6+ caractères) requis" });
  if (db.users.some(u => u.phone === phone)) return res.status(409).json({ error: "Numéro déjà inscrit" });
  const u = { id: uid(), phone, hash: await bcrypt.hash(password, 10), balance: 0, createdAt: Date.now() };
  db.users.push(u); save();
  res.json({ token: token(u) });
});
app.post("/api/login", limit(10), async (req, res) => {
  const { phone, password } = req.body || {};
  const u = db.users.find(x => x.phone === phone);
  if (!u || !(await bcrypt.compare(password || "", u.hash))) return res.status(401).json({ error: "Identifiants incorrects" });
  res.json({ token: token(u) });
});

// --- Données publiques ---
app.get("/api/offers", (req, res) => res.json({ offers: OFFERS, topups: TOPUPS }));

// Historique public : tous les coupons dont le résultat est connu, gagnés ET perdus.
app.get("/api/history", (req, res) => {
  const done = db.coupons.filter(c => c.result).sort((a, b) => b.date.localeCompare(a.date))
    .map(({ id, date, tier, match, pick, odds, result }) => ({ id, date, tier, match, pick, odds, result }));
  const n = done.length, wins = done.filter(c => c.result === "G").length;
  const roi = n ? done.reduce((s, c) => s + (c.result === "G" ? c.odds - 1 : -1), 0) / n * 100 : 0;
  res.json({ count: n, winRate: n ? wins / n * 100 : 0, roi, coupons: done });
});

// --- Compte client ---
app.get("/api/me", auth, (req, res) => {
  const purchases = db.purchases.filter(p => p.userId === req.user.id).map(p => ({
    ...p,
    coupons: p.claimed.map(id => db.coupons.find(c => c.id === id)).filter(Boolean)
  }));
  res.json({ phone: req.user.phone, balance: req.user.balance, purchases });
});

// Recharge : crée un paiement en attente, renvoie le lien du prestataire.
app.post("/api/topup", auth, async (req, res) => {
  const amount = Number(req.body.amount);
  if (!TOPUPS.includes(amount)) return res.status(400).json({ error: "Montant invalide" });
  const pay = { id: uid(), userId: req.user.id, amount, status: "pending", createdAt: Date.now() };
  db.payments.push(pay); save();
  try { res.json({ paymentId: pay.id, ...(await createPayment({ id: pay.id, amount, phone: req.user.phone })) }); }
  catch (e) { res.status(502).json({ error: e.message }); }
});

// Le solde n'est crédité QUE sur confirmation du prestataire (webhook signé), une seule fois.
function creditPayment(id) {
  const pay = db.payments.find(p => p.id === id);
  if (!pay || pay.status === "paid") return false;
  pay.status = "paid"; pay.paidAt = Date.now();
  db.users.find(u => u.id === pay.userId).balance += pay.amount;
  save(); return true;
}
app.post("/api/webhook/payment", (req, res) => {
  // ADAPTER à la méthode de signature réelle de votre prestataire.
  const sig = crypto.createHmac("sha256", process.env.PAYMENT_WEBHOOK_SECRET || "").update(req.raw || "").digest("hex");
  const given = String(req.headers["x-signature"] || "");
  if (given.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(sig)))
    return res.status(401).end();
  if (req.body.status === "success") creditPayment(req.body.paymentId);
  res.json({ ok: true });
});
if (process.env.PAYMENT_MODE !== "live")
  app.get("/api/dev/confirm/:id", (req, res) => res.json({ credited: creditPayment(req.params.id) }));

// Achat d'une offre : débite le solde et ouvre des "droits" à coupons.
app.post("/api/buy", auth, (req, res) => {
  const o = OFFERS.find(x => x.id === req.body.offerId);
  if (!o) return res.status(400).json({ error: "Offre inconnue" });
  if (req.user.balance < o.price) return res.status(402).json({ error: "Solde insuffisant" });
  req.user.balance -= o.price;
  const p = { id: uid(), userId: req.user.id, offerId: o.id, title: o.title, tier: o.tier, n: o.n, perDay: !!o.perDay, price: o.price, ts: Date.now(), claimed: [] };
  db.purchases.push(p); save();
  res.json({ purchaseId: p.id, balance: req.user.balance });
});

// Débloquer un coupon publié, avec un droit d'achat (1 par jour max pour un pack quotidien).
app.post("/api/claim", auth, (req, res) => {
  const p = db.purchases.find(x => x.id === req.body.purchaseId && x.userId === req.user.id);
  const c = db.coupons.find(x => x.id === req.body.couponId);
  if (!p || !c) return res.status(404).json({ error: "Introuvable" });
  if (c.tier !== p.tier || c.result) return res.status(400).json({ error: "Coupon non disponible pour cette offre" });
  if (p.claimed.includes(c.id)) return res.json({ coupon: c });
  if (p.claimed.length >= p.n) return res.status(400).json({ error: "Tous les coupons de cette offre sont utilisés" });
  const today = new Date().toISOString().slice(0, 10);
  if (p.perDay && p.claimed.some(id => db.coupons.find(x => x.id === id)?.date === today && c.date === today))
    return res.status(400).json({ error: "Un seul coupon par jour pour ce pack" });
  p.claimed.push(c.id); save();
  res.json({ coupon: c });
});

app.use("/api/admin", limit(30)); // freine les essais de clé admin

// Coupons ouverts : identifiants seulement (le contenu n'est visible qu'après déblocage).
app.get("/api/coupons/open", (req, res) =>
  res.json(db.coupons.filter(c => !c.result).map(({ id, date, tier }) => ({ id, date, tier }))));

// --- Administration (vous) ---
app.get("/api/admin/coupons", admin, (req, res) => res.json(db.coupons));
// Un coupon publié n'est jamais modifiable ni supprimable : seul le résultat est ajouté, une fois.
app.post("/api/admin/coupons", admin, (req, res) => {
  const { tier, date, match, pick, odds, analysis } = req.body || {};
  if (!["s", "m", "l", "d2"].includes(tier) || !date || !match || !pick || !(Number(odds) > 1)) return res.status(400).json({ error: "Champs invalides" });
  const c = { id: uid(), tier, date, match, pick, odds: Number(odds), analysis: analysis || "", result: null, publishedAt: Date.now() };
  db.coupons.push(c); save(); res.json(c);
});
app.patch("/api/admin/coupons/:id/result", admin, (req, res) => {
  const c = db.coupons.find(x => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: "Introuvable" });
  if (c.result) return res.status(409).json({ error: "Résultat déjà enregistré" });
  if (!["G", "P"].includes(req.body.result)) return res.status(400).json({ error: "G ou P" });
  c.result = req.body.result; c.settledAt = Date.now(); save(); res.json(c);
});

const PUBDIR = path.join(__dirname, "public");
if (fs.existsSync(PUBDIR)) app.use(express.static(PUBDIR));
else {
  // Dépôt « aplati » (pas de dossier public) : on ne sert que les 3 fichiers du site,
  // jamais le code du serveur ni la base de données.
  const send = f => (req, res) => res.sendFile(path.join(__dirname, f));
  app.get(["/", "/index.html"], send("index.html"));
  app.get("/admin.html", send("admin.html"));
  app.get("/logo.svg", send("logo.svg"));
}
app.listen(process.env.PORT || 3000, () => console.log("PronoClair en ligne"));
