const { createHash } = require("crypto");
const sharp = require("sharp");

// --- CONFIG ---
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_BUCKET = process.env.SUPABASE_BUCKET || "Bistro3Irmao";

// Tamanhos alvo (largura x altura)
const TARGET_SIZES = {
  hero: { w: 1600, h: 900 },
  prato: { w: 720, h: 900 },
  cardapio: { w: 640, h: 480 },
  logo: { w: 0, h: 0 }, // 0x0 = só re-encoda, sem crop
};

// Magic bytes para detectar formato
const MAGIC_GIF = Buffer.from([0x47, 0x49, 0x46, 0x38]); // "GIF8"

function detectFormat(buffer) {
  if (!buffer || buffer.length < 4) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "JPEG";
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return "PNG";
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") return "WebP";
  if (buffer.subarray(0, 4).equals(MAGIC_GIF)) return "GIF";
  return null;
}

/**
 * Valida upload: formato, tamanho, magic bytes, não-animado.
 * Rejeita GIF, vídeo, SVG (<?xml / <svg) e WebP animado (pages > 1).
 * Retorna { ok, format, error }.
 */
async function validateUpload(buffer, maxBytes = 2 * 1024 * 1024) {
  const size = buffer.length;
  if (size === 0) return { ok: false, error: "arquivo vazio" };
  if (size > maxBytes) return { ok: false, error: `tamanho ${Math.round(size / 1024)} KB > limite ${Math.round(maxBytes / 1024)} KB` };

  const fmt = detectFormat(buffer);
  if (!fmt) {
    const head = buffer.subarray(0, 64).toString("latin1").trimStart();
    if (head.startsWith("<?xml") || head.startsWith("<svg")) return { ok: false, error: "SVG não permitido" };
    return { ok: false, error: "formato não reconhecido (não é JPEG/PNG/WebP)" };
  }
  if (fmt === "GIF") return { ok: false, error: "GIF não permitido" };

  // Rejeitar WebP animado (sharp detecta pages/frames)
  if (fmt === "WebP") {
    try {
      const meta = await sharp(buffer).metadata();
      if (meta.pages && meta.pages > 1) return { ok: false, error: "WebP animado não permitido" };
    } catch {
      // se sharp falhar, prossegue (já validou magic bytes)
    }
  }

  return { ok: true, format: fmt };
}

/**
 * Processa imagem com sharp: rota + resize + WebP q80.
 * Retorna buffer WebP.
 */
async function processImage(buffer, sizeKey) {
  const { w, h } = TARGET_SIZES[sizeKey] || TARGET_SIZES.prato;
  let pipe = sharp(buffer)
    .rotate() // auto-rotacionar baseado em EXIF
    .webp({ quality: 80, effort: 6, smartSubsample: true });
  if (w && h) pipe = pipe.resize(w, h, { fit: "cover", position: "center" });
  return pipe.toBuffer();
}

/**
 * Upload para Supabase Storage (bucket público).
 */
async function uploadImage(bodyBuffer, path) {
  const url = `${SUPABASE_URL}/storage/v1/object/${SUPABASE_BUCKET}/${path}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "image/webp",
      "x-upsert": "true",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
    body: bodyBuffer,
  });

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Supabase upload ${res.status}: ${txt}`);
  }

  return `${SUPABASE_URL}/storage/v1/object/public/${SUPABASE_BUCKET}/${path}`;
}

/**
 * Chave (filename) versionada por hash sha256: "hero.webp" -> "hero-<hash10>.webp"
 */
function imageKey(filename, buffer) {
  const hash = createHash("sha256").update(buffer).digest("hex").slice(0, 10);
  const nameWithoutExt = filename.replace(/\.[^ .]+$/, "");
  return `${nameWithoutExt}-${hash}.webp`;
}

/**
 * Deleta imagem do Supabase Storage.
 * Aceita URL pública completa. Só apaga se host for o nosso bucket (segurança).
 * Ignora 404 (já não existe). Retorna true se deletou, false se ignorou/erro.
 */
async function deleteImage(publicUrl) {
  if (!publicUrl || typeof publicUrl !== "string") return false;
  try {
    const url = new URL(publicUrl);
    const expectedHost = new URL(SUPABASE_URL).host;
    if (url.host !== expectedHost) {
      console.warn("deleteImage: URL de outro host, ignorando:", publicUrl);
      return false;
    }
    // public URL: https://host/storage/v1/object/public/bucket/path
    const parts = url.pathname.split("/");
    const bucketIdx = parts.indexOf("public");
    if (bucketIdx === -1 || bucketIdx + 2 >= parts.length) return false;
    const bucket = parts[bucketIdx + 1];
    if (bucket !== SUPABASE_BUCKET) return false;
    const objectPath = parts.slice(bucketIdx + 2).join("/");
    const delUrl = `${SUPABASE_URL}/storage/v1/object/${bucket}/${objectPath}`;
    const res = await fetch(delUrl, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` },
    });
    if (res.ok || res.status === 404) return true;
    const txt = await res.text();
    console.warn("deleteImage falhou:", res.status, txt);
    return false;
  } catch (e) {
    console.warn("deleteImage erro:", e.message);
    return false;
  }
}

module.exports = { detectFormat, validateUpload, processImage, uploadImage, imageKey, deleteImage };