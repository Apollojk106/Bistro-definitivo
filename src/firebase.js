const admin = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

function loadEnv() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_BASE64) return;
  const fs = require("fs");
  const path = require("path");
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim();
    if (!(key in process.env)) process.env[key] = val;
  }
}
loadEnv();

let app = null;
let db = null;
let initError = null;

const b64 = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
if (b64) {
  try {
    const json = JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
    if (!json.project_id) throw new Error("service account missing project_id");
    app = admin.getApps().length ? admin.app() : admin.initializeApp({ credential: admin.cert(json) });
    db = getFirestore(app);
  } catch (e) {
    initError = e;
    console.warn("Firebase init failed:", e.message);
  }
} else {
  initError = new Error("FIREBASE_SERVICE_ACCOUNT_BASE64 não definida");
}

module.exports = { app, db, initError };