const { db, initError } = require("./firebase");
const fs = require("fs");
const path = require("path");

const CONTEUDO_PATH = path.join(process.cwd(), "site/admin/conteudo.json");
const CARDAPIO_PATH = path.join(process.cwd(), "site/admin/cardapio/cardapio.json");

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

async function getConteudo() {
  if (db) {
    try {
      const snap = await db.doc("site/conteudo").get();
      if (snap.exists) return snap.data();
    } catch (e) {
      console.warn("Firestore getConteudo failed, falling back:", e.message);
    }
  }
  return readLocal(CONTEUDO_PATH, { imagens: {} });
}

async function saveConteudo(data) {
  if (db) {
    try {
      await db.doc("site/conteudo").set(data, { merge: true });
      const snap = await db.doc("site/conteudo").get();
      if (snap.exists) return snap.data();
    } catch (e) {
      console.warn("Firestore saveConteudo failed, falling back:", e.message);
    }
  }
  writeLocal(CONTEUDO_PATH, data);
  return data;
}

async function getCardapio() {
  if (db) {
    try {
      const snap = await db.doc("site/cardapio").get();
      if (snap.exists) return snap.data();
    } catch (e) {
      console.warn("Firestore getCardapio failed, falling back:", e.message);
    }
  }
  return readLocal(CARDAPIO_PATH, {});
}

async function saveCardapio(data) {
  if (db) {
    try {
      await db.doc("site/cardapio").set(data); // overwrite entire doc
      const snap = await db.doc("site/cardapio").get();
      if (snap.exists) return snap.data();
    } catch (e) {
      console.warn("Firestore saveCardapio failed, falling back:", e.message);
    }
  }
  writeLocal(CARDAPIO_PATH, data);
  return data;
}

async function updateImagens(imagemMap) {
  if (db) {
    try {
      const snap = await db.doc("site/conteudo").get();
      const existing = snap.exists && snap.data().imagens ? snap.data().imagens : {};
      const merged = { ...existing, ...imagemMap };
      await db.doc("site/conteudo").update({ imagens: merged });
      const snap2 = await db.doc("site/conteudo").get();
      if (snap2.exists && snap2.data().imagens) return snap2.data().imagens;
    } catch (e) {
      console.warn("Firestore updateImagens failed, falling back:", e.message);
    }
  }
  const local = readLocal(CONTEUDO_PATH, { imagens: {} });
  local.imagens = { ...local.imagens, ...imagemMap };
  writeLocal(CONTEUDO_PATH, local);
  return local.imagens;
}

async function getImagens() {
  if (db) {
    try {
      const snap = await db.doc("site/conteudo").get();
      if (snap.exists && snap.data().imagens) return snap.data().imagens;
    } catch (e) {
      console.warn("Firestore getImagens failed, falling back:", e.message);
    }
  }
  const local = readLocal(CONTEUDO_PATH, { imagens: {} });
  return local.imagens || {};
}

module.exports = { getConteudo, saveConteudo, getCardapio, saveCardapio, updateImagens, getImagens };