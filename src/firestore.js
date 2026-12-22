const { db, initError } = require("./firebase");
const fs = require("fs");
const path = require("path");

const CONTEUDO_PATH = path.join(process.cwd(), "site/admin/conteudo.json");
const CARDAPIO_PATH = path.join(process.cwd(), "site/admin/cardapio/cardapio.json");

// --- In-memory cache (por instância Lambda) ---
const CACHE_TTL_MS = 60 * 1000; // 60s
let conteudoCache = { data: null, version: null, ts: 0 };
let cardapioCache = { data: null, version: null, ts: 0 };

function isCacheFresh(cache) {
  return cache.data && Date.now() - cache.ts < CACHE_TTL_MS;
}

function invalidateCache(type) {
  if (type === "conteudo" || type === "both") conteudoCache = { data: null, version: null, ts: 0 };
  if (type === "cardapio" || type === "both") cardapioCache = { data: null, version: null, ts: 0 };
}

function readLocal(filePath, fallback = null) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    }
  } catch (e) {
    console.warn("Local read failed:", filePath, e.message);
  }
  return fallback;
}

function writeLocal(filePath, data) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
    return true;
  } catch (e) {
    console.warn("Local write failed:", filePath, e.message);
    return false;
  }
}

async function getConteudo(forceFresh = false) {
  if (!forceFresh && isCacheFresh(conteudoCache)) return conteudoCache.data;

  if (db) {
    try {
      const snap = await db.doc("site/conteudo").get();
      if (snap.exists) {
        const data = snap.data();
        // Garantir version
        if (!data.versao) data.versao = Date.now();
        conteudoCache = { data, version: data.versao, ts: Date.now() };
        return data;
      }
    } catch (e) {
      console.warn("Firestore getConteudo failed, falling back:", e.message);
    }
  }
  const local = readLocal(CONTEUDO_PATH, { imagens: {} });
  if (!local.versao) local.versao = Date.now();
  conteudoCache = { data: local, version: local.versao, ts: Date.now() };
  return local;
}

async function saveConteudo(data) {
  const version = Date.now();
  const payload = { ...data, versao: version };

  if (db) {
    try {
      await db.doc("site/conteudo").set(payload, { merge: true });
      const snap = await db.doc("site/conteudo").get();
      if (snap.exists) {
        const saved = snap.data();
        conteudoCache = { data: saved, version: saved.versao, ts: Date.now() };
        return saved;
      }
    } catch (e) {
      // Se tem credencial (db), FALHAR em vez de cair no local silenciosamente
      console.error("Firestore saveConteudo failed:", e.message);
      throw new Error("Falha ao salvar no Firestore: " + e.message);
    }
  }
  // Fallback local SÓ quando não há db (dev sem credencial)
  payload.versao = version;
  writeLocal(CONTEUDO_PATH, payload);
  conteudoCache = { data: payload, version, ts: Date.now() };
  return payload;
}

async function getCardapio(forceFresh = false) {
  if (!forceFresh && isCacheFresh(cardapioCache)) return cardapioCache.data;

  if (db) {
    try {
      const snap = await db.doc("site/cardapio").get();
      if (snap.exists) {
        const data = snap.data();
        if (!data.versao) data.versao = Date.now();
        cardapioCache = { data, version: data.versao, ts: Date.now() };
        return data;
      }
    } catch (e) {
      console.warn("Firestore getCardapio failed, falling back:", e.message);
    }
  }
  const local = readLocal(CARDAPIO_PATH, {});
  if (!local.versao) local.versao = Date.now();
  cardapioCache = { data: local, version: local.versao, ts: Date.now() };
  return local;
}

async function saveCardapio(data) {
  const version = Date.now();
  const payload = { ...data, versao: version };

  if (db) {
    try {
      await db.doc("site/cardapio").set(payload); // overwrite entire doc
      const snap = await db.doc("site/cardapio").get();
      if (snap.exists) {
        const saved = snap.data();
        cardapioCache = { data: saved, version: saved.versao, ts: Date.now() };
        return saved;
      }
    } catch (e) {
      console.error("Firestore saveCardapio failed:", e.message);
      throw new Error("Falha ao salvar cardápio no Firestore: " + e.message);
    }
  }
  payload.versao = version;
  writeLocal(CARDAPIO_PATH, payload);
  cardapioCache = { data: payload, version, ts: Date.now() };
  return payload;
}

async function updateImagens(imagemMap) {
  if (db) {
    try {
      const snap = await db.doc("site/conteudo").get();
      const existing = snap.exists && snap.data().imagens ? snap.data().imagens : {};
      const merged = { ...existing, ...imagemMap };
      await db.doc("site/conteudo").update({ imagens: merged });
      const snap2 = await db.doc("site/conteudo").get();
      if (snap2.exists && snap2.data().imagens) {
        const data = snap2.data();
        if (!data.versao) data.versao = Date.now();
        conteudoCache = { data, version: data.versao, ts: Date.now() };
        return data.imagens;
      }
    } catch (e) {
      console.error("Firestore updateImagens failed:", e.message);
      throw new Error("Falha ao atualizar imagens no Firestore: " + e.message);
    }
  }
  const local = readLocal(CONTEUDO_PATH, { imagens: {} });
  local.imagens = { ...local.imagens, ...imagemMap };
  local.versao = Date.now();
  writeLocal(CONTEUDO_PATH, local);
  conteudoCache = { data: local, version: local.versao, ts: Date.now() };
  return local.imagens;
}

async function getImagens(forceFresh = false) {
  const data = await getConteudo(forceFresh);
  return data?.imagens || {};
}

// Expor invalidação para uso interno (ex.: após save)
module.exports = {
  getConteudo,
  saveConteudo,
  getCardapio,
  saveCardapio,
  updateImagens,
  getImagens,
  invalidateCache,
};