# PronoClair – site complet

Contenu : `server.js` (API), `payments.js` (paiement), `public/` (site : index.html, admin.html, logo.svg).

## Lancer sur un ordinateur
1. `npm install`
2. Copier `.env.example` en `.env` et changer `JWT_SECRET` et `ADMIN_KEY`.
3. `npm start` puis ouvrir http://localhost:3000

## Utilisation
- Site public : `/` (Accueil, Offres, Historique, Mon espace).
- Vous : `/admin.html` (clé = `ADMIN_KEY`) pour publier un coupon, puis enregistrer Gagné/Perdu. Un coupon publié ou un résultat enregistré ne se modifie plus.
- `PAYMENT_MODE=sandbox` : les recharges sont simulées (pour tester seulement).

## Héberger (Render, Railway ou VPS)
1. Mettre ce dossier sur GitHub (sans `.env`).
2. Créer un « Web Service » Node : build `npm install`, start `npm start`.
3. Ajouter les variables d'environnement du `.env`.
4. IMPORTANT : `db.json` doit être sur un disque persistant, sinon comptes et soldes sont perdus à chaque redémarrage. Ajoutez un disque persistant ou remplacez-le par PostgreSQL.
5. Utiliser HTTPS (fourni par ces hébergeurs).

## Avant d'ouvrir au public
- Brancher un vrai prestataire Mobile Money dans `payments.js`, adapter la vérification de signature du webhook (`server.js`), puis mettre `PAYMENT_MODE=live`.
- Vérifier la réglementation locale (licence, âge légal, publicité).
