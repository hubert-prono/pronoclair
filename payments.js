// Couche paiement. En "sandbox", le paiement est simulé.
// En "live", branchez ici l'API de votre prestataire Mobile Money
// (agrégateur type CinetPay, PayDunya, FedaPay, Flutterwave...) en suivant SA documentation.
async function createPayment({ id, amount, phone }) {
  if (process.env.PAYMENT_MODE !== "live") {
    return { url: `/api/dev/confirm/${id}` };
  }
  // TODO (live) : appeler l'API du prestataire avec { id, amount, phone, notify_url: <URL du webhook> }
  // et retourner { url: <lien de paiement renvoyé par le prestataire> }.
  throw new Error("Prestataire de paiement non branché (voir payments.js)");
}
module.exports = { createPayment };
