#!/usr/bin/env node
// Migração: JSONs locais + imagens locais → Firestore + Supabase Storage
// CommonJS (require). Usa fetch global nativo do Node (node-fetch v3 é ESM-only e quebrava).
const fs = require("fs");
const path = require("path");
const sharp = require("sharp");
const { initializeApp, cert, getApps } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { createHash } = require("crypto");

// --- .env ---
const env = {};
for (const line of fs.readFileSync(path.join(process.cwd(), ".env"), "utf8").split(/\r?\n/)) {
  const t = line.trim();
  if (!t || t.startsWith("#")) continue;
  const i = t.indexOf("=");
  if (i < 0) continue;
  env[t.slice(0, i).trim()] = t.slice(i + 1).trim();
}

const fbB64 = env.FIREBASE_SERVICE_ACCOUNT_BASE64;
if (!fbB64) throw new Error("FIREBASE_SERVICE_ACCOUNT_BASE64 não definida no .env");
const fbJson = JSON.parse(Buffer.from(fbB64, "base64").toString("utf8"));

const fbApp = getApps().length ? getApps()[0] : initializeApp({ credential: cert(fbJson) });
const db = getFirestore(fbApp);

const SUPA_URL = env.SUPABASE_URL;
const SUPA_KEY = env.SUPABASE_SERVICE_ROLE_KEY;
const SUPA_BUCKET = env.SUPABASE_BUCKET || "Bistro3Irmao";
if (!SUPA_URL || !SUPA_KEY) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY ausentes no .env");

// --- Tamanhos ---
const TARGET = { hero: { w: 1600, h: 900 }, prato: { w: 720, h: 900 }, cardapio: { w: 640, h: 480 } };

// --- Helpers ---
function detectFormat(b) {
  if (b.length < 4) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "JPEG";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "PNG";
  if (b.length >= 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP") return "WebP";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "GIF";
  return null;
}

function validateUpload(b, maxBytes = 2 * 1024 * 1024) {
  if (b.length === 0) return { ok: false, error: "arquivo vazio" };
  if (b.length > maxBytes) return { ok: false, error: `tamanho ${Math.round(b.length / 1024)} KB > 2 MB` };
  const fmt = detectFormat(b);
  if (!fmt) return { ok: false, error: "formato não reconhecido" };
  if (fmt === "GIF") return { ok: false, error: "GIF não permitido" };
  if (b.length >= 4 && b[0] === 0x3c && b[1] === 0x3f) return { ok: false, error: "SVG não permitido" };
  return { ok: true, format: fmt };
}

// sizeKey = hero | prato | cardapio | logo (logo: só re-encoda, sem crop)
async function processImage(buffer, sizeKey) {
  let pipe = sharp(buffer).rotate();
  if (sizeKey !== "logo") {
    const { w, h } = TARGET[sizeKey] || TARGET.prato;
    pipe = pipe.resize(w, h, { fit: "cover", position: "center" });
  }
  return pipe.webp({ quality: 80, effort: 6, smartSubsample: true }).toBuffer();
}

async function uploadWebp(body, objectPath) {
  const res = await fetch(`${SUPA_URL}/storage/v1/object/${SUPA_BUCKET}/${objectPath}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${SUPA_KEY}`,
      "Content-Type": "image/webp",
      "x-upsert": "true",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
    body,
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return `${SUPA_URL}/storage/v1/object/public/${SUPA_BUCKET}/${objectPath}`;
}

function hashedName(filename, buffer) {
  const hash = createHash("sha256").update(buffer).digest("hex").slice(0, 10);
  return `${filename.replace(/\.[^ .]+$/, "")}-${hash}.webp`;
}

// Só aceita os dois diretórios locais de imagens usados na migração.
function sanitizeImageDir(dir) {
  const allowed = [path.join("site", "images"), path.join("site", "admin", "cardapio", "imagens")];
  return allowed.includes(dir) ? dir : null;
}

// Sobe todas as imagens de um diretório.
// sizeKeyFor(name) define o tamanho; destPrefix = "site" | "cardapio".
// Retorna mapa { nomeOriginal: urlPublica }
async function uploadDir(dir, destPrefix, sizeKeyFor) {
  const map = {};
  const safeDir = sanitizeImageDir(dir);
  if (!safeDir) { console.log(`(diretório não permitido: ${dir})`); return map; }
  if (!fs.existsSync(safeDir)) { console.log(`(sem diretório ${safeDir})`); return map; }
  const files = fs.readdirSync(safeDir).filter(f => /\.(webp|jpe?g|png)$/i.test(f) && !f.startsWith("SaveClip"));
  console.log(`Encontradas ${files.length} imagens em ${safeDir}`);
  for (const name of files) {
    try {
      const safeFileName = path.basename(name);
      const buf = fs.readFileSync(path.join(safeDir, safeFileName));
      const v = validateUpload(buf);
      if (!v.ok) { console.warn(`⚠️ ${name}: ${v.error}`); continue; }
      const webp = await processImage(buf, sizeKeyFor(name));
      const objectPath = `${destPrefix}/${hashedName(name, webp)}`;
      const url = await uploadWebp(webp, objectPath);
      map[name] = url; // chave = nome original → casa com os campos do JSON
      console.log(`✅ ${name} → ${url}`);
    } catch (e) {
      console.error(`❌ ${name}: ${e.message}`);
    }
  }
  return map;
}

function siteSizeKey(name) {
  const n = name.toLowerCase();
  if (n.startsWith("hero")) return "hero";
  if (n.startsWith("logo")) return "logo";
  return "prato"; // prato-*, galeria-*
}

async function main() {
  // --- conteúdo + fotos do site ---
  console.log("\n=== site/conteudo + fotos do site ===");
  const conteudo = JSON.parse(fs.readFileSync(path.join("site", "admin", "conteudo.json"), "utf8"));
  const imagens = await uploadDir(path.join("site", "images"), "site", siteSizeKey);
  await db.doc("site/conteudo").set({
    ...conteudo,
    imagens,
    atualizadoEm: new Date().toISOString(),
  }, { merge: true });
  console.log(`✅ site/conteudo gravado (${Object.keys(imagens).length} imagens mapeadas)`);

  // --- cardápio ---
  console.log("\n=== site/cardapio + fotos do cardápio ===");
  const cardapio = JSON.parse(fs.readFileSync(path.join("site", "admin", "cardapio", "cardapio.json"), "utf8"));
  const cImgs = await uploadDir(path.join("site", "admin", "cardapio", "imagens"), "cardapio", () => "cardapio");

  // troca campos `imagem` (caminho local) pela URL do Supabase
  const walk = (obj) => {
    if (!obj || typeof obj !== "object") return;
    for (const [k, v] of Object.entries(obj)) {
      if (k === "imagem" && typeof v === "string" && v.startsWith("/")) {
        const nome = v.split("/").pop();
        if (cImgs[nome]) obj[k] = cImgs[nome];
        else console.warn(`⚠️ sem upload para ${nome}`);
      } else if (v && typeof v === "object") walk(v);
    }
  };
  walk(cardapio);
  await db.doc("site/cardapio").set(cardapio, { merge: true });
  console.log(`✅ site/cardapio gravado (${Object.keys(cImgs).length} imagens mapeadas)`);

  console.log("\n=== Migração concluída ===");
}

main().catch(e => { console.error("❌ Erro na migração:", e); process.exit(1); });
