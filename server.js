const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AuthManager = require('./auth');
const { getConteudo, saveConteudo, getCardapio, saveCardapio, updateImagens, getImagens } = require('./src/firestore');
const { validateUpload, processImage, uploadImage, imageKey, deleteImage } = require('./src/images');


function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim();
    if (!(key in process.env)) process.env[key] = val;
  }
}
loadEnv();

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'site');

const authManager = new AuthManager();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

// Valida a URL do estático e devolve só caminho seguro dentro de site/ (sem '..', '\' ou ':').
function sanitizeStaticPath(url) {
  if (!/^\/\w[\w./-]*$/.test(url) || /(^|\/)\.\.(\/|$)/.test(url)) return null;
  return url;
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function serveFile(res, filePath) {
  // filePath vem de rotas internas controladas; o prefixo é conferido depois do normalize.
  const resolved = path.normalize(filePath);
  if (resolved !== PUBLIC_DIR && !resolved.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 - Acesso negado');
    return;
  }
  fs.readFile(resolved, (err, content) => {
    if (err) {
      if (err.code === 'ENOENT') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 - Arquivo não encontrado');
      } else {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('500 - Erro interno do servidor');
      }
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const headers = { 'Content-Type': getMimeType(filePath) };
    if (['.webp', '.jpg', '.jpeg', '.png', '.gif', '.json'].includes(ext)) {
      headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
    }
    res.writeHead(200, headers);
    res.end(content);
  });
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function requireAuth(req, res) {
  const payload = await authManager.verifyToken(req);
  if (!payload) {
    sendJson(res, 401, { error: 'Não autenticado' });
    return null;
  }
  return payload;
}

function parseMultipart(buffer, boundary) {
  const boundaryBuffer = Buffer.from(`--${boundary}`);
  const result = { fields: {}, file: null };
  let pos = 0;
  while (true) {
    const start = buffer.indexOf(boundaryBuffer, pos);
    if (start === -1) break;
    const nextBoundary = buffer.indexOf(boundaryBuffer, start + boundaryBuffer.length);
    if (nextBoundary === -1) break;
    const part = buffer.slice(start + boundaryBuffer.length, nextBoundary);
    pos = nextBoundary;
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd === -1) continue;
    const headers = part.slice(0, headerEnd).toString();
    const content = part.slice(headerEnd + 4, part.length - 2);
    const nameMatch = headers.match(/name="([^"]+)"/);
    const filenameMatch = headers.match(/filename="([^"]+)"/);
    if (nameMatch) {
      const name = nameMatch[1];
      if (filenameMatch) {
        const filename = filenameMatch[1];
        const contentTypeMatch = headers.match(/Content-Type: ([^\r\n]+)/);
        result.file = {
          fieldname: name,
          filename,
          contentType: contentTypeMatch ? contentTypeMatch[1].trim() : 'application/octet-stream',
          data: content,
        };
      } else {
        result.fields[name] = content.toString().trim();
      }
    }
  }
  return result;
}

function readBody(req, maxBytes) {
  if (req.body !== undefined && req.body !== null) {
    const buf = Buffer.isBuffer(req.body) ? req.body
      : typeof req.body === 'string' ? Buffer.from(req.body)
      : Buffer.from(JSON.stringify(req.body));
    if (maxBytes && buf.length > maxBytes) return Promise.reject(new Error('too_large'));
    return Promise.resolve(buf);
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', c => {
      if (done) return;
      size += c.length;
      if (maxBytes && size > maxBytes) {
        done = true;
        reject(new Error('too_large'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!done) resolve(Buffer.concat(chunks)); });
    req.on('error', e => { if (!done) { done = true; reject(e); } });
  });
}

const MAX_JSON_BYTES = 256 * 1024;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_UPLOAD_BYTES = MAX_IMAGE_BYTES + 64 * 1024;
const SITE_PHOTOS = new Set([
  'hero.webp',
  'prato-1.webp', 'prato-2.webp', 'prato-3.webp',
  'galeria-1.webp', 'galeria-2.webp', 'galeria-3.webp',
  'galeria-4.webp', 'galeria-5.webp', 'galeria-6.webp',
  'logo.webp',
]);

// --- Rate limiting & segurança ---
const GLOBAL_LOGIN_MAX_PER_MIN = 20; // limite global de falhas/min
// Rate limit global: array de timestamps das falhas recentes
const globalFailures = [];

function cleanupGlobalFailures() {
  const cutoff = Date.now() - 60 * 1000;
  while (globalFailures.length && globalFailures[0] < cutoff) globalFailures.shift();
}

function isGloballyBlocked() {
  cleanupGlobalFailures();
  return globalFailures.length >= GLOBAL_LOGIN_MAX_PER_MIN;
}

function recordGlobalFailure() {
  globalFailures.push(Date.now());
}

function checkOrigin(req) {
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  if (!origin && !referer) return true; // requests sem origin (ex.: curl) passam
  const host = req.headers.host;
  try {
    const allowed = origin ? new URL(origin).host === host : new URL(referer).host === host;
    if (!allowed) console.warn("Origin/Referer mismatch:", { origin, referer, host });
    return allowed;
  } catch {
    return false; // URL malformada
  }
}

async function requireAuthWithOrigin(req, res) {
  if (!checkOrigin(req)) {
    sendJson(res, 403, { error: 'Origem não permitida' });
    return null;
  }
  return requireAuth(req, res);
}

// Validar SESSION_SECRET no boot
const sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret || sessionSecret === 'dev-secret' || sessionSecret.length < 32) {
  console.error('ERRO: SESSION_SECRET não configurado, inseguro ou muito curto (mín. 32 caracteres). Defina no .env / Vercel.');
  process.exit(1);
}

async function readUploadBody(req, res) {
  try {
    const buffer = await readBody(req, MAX_UPLOAD_BYTES);
    return buffer;
  } catch (e) {
    sendJson(res, e.message === 'too_large' ? 413 : 400, {
      error: e.message === 'too_large' ? 'Arquivo maior que 2 MB.' : 'Não foi possível ler o envio.'
    });
    return null;
  }
}

function readMultipartReq(req, res) {
  const contentType = req.headers['content-type'] || '';
  if (!contentType.includes('multipart/form-data')) {
    sendJson(res, 400, { error: 'Content-Type deve ser multipart/form-data' });
    return null;
  }
  const boundary = contentType.split('boundary=')[1];
  if (!boundary) { sendJson(res, 400, { error: 'Boundary não encontrado' }); return null; }
  return boundary;
}

function validateCardapio(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'O cardápio deve ser um objeto JSON.';
  for (const [categoria, itens] of Object.entries(data)) {
    if (!categoria.trim()) return 'Nome de categoria vazio.';
    if (!itens || typeof itens !== 'object' || Array.isArray(itens)) return `Categoria "${categoria}" inválida.`;
    for (const [nome, item] of Object.entries(itens)) {
      if (!nome.trim()) return `Item sem nome na categoria "${categoria}".`;
      if (!item || typeof item !== 'object' || Array.isArray(item)) return `Item "${nome}" inválido.`;
      if (typeof item.descricao !== 'string') return `Item "${nome}": descrição inválida.`;
      if (typeof item.valor !== 'number' || !Number.isFinite(item.valor) || item.valor < 0) return `Item "${nome}": valor inválido.`;
      if (typeof item.imagem !== 'string') return `Item "${nome}": imagem inválida.`;
    }
  }
  return null;
}

const CONTEUDO_SCHEMA = {
  restaurante: { nome: 80, subtitulo: 80, instagram: 120, telefone: 40, endereco: 200, mensagemWhatsapp: 300 },
  topo: {
    heroSelo: 80, heroTitulo: 120, heroTexto: 400, heroBotaoPrincipal: 40, heroBotaoSecundario: 40,
    botaoTopo: 40, botaoFlutuante: 40, statusAberto: 40, statusFechado: 40, statusFecha: 40, statusAbre: 40
  },
  numeros: { notaValor: 12, notaRotulo: 60, avaliacoesValor: 12, avaliacoesRotulo: 60, anosValor: 12, anosRotulo: 60 },
  sobre: { selo: 80, titulo: 140, texto: 2000, link: 60 },
  destaques: { selo: 80, titulo: 140, texto: 600, botao: 60, linkCardapio: 60 },
  galeria: { selo: 80, titulo: 140, texto: 600 },
  depoimentos: { selo: 80, titulo: 140, texto: 600, linkTexto: 100, link: 500 },
  faq: { selo: 80, titulo: 140, texto: 600 },
  localizacao: { selo: 80, titulo: 140, texto: 600, horariosTitulo: 60, link: 60, mapaTitulo: 60, mapaTexto: 200, mapaLink: 600 },
  rodape: { texto: 200, contatoTitulo: 60, redesTitulo: 60, razaoSocial: 140, cnpj: 30, politicaTexto: 60 }
};
const CONTEUDO_OPCIONAIS = new Set(['rodape.razaoSocial', 'rodape.cnpj']);
const CONTEUDO_ARRAYS = { restaurante: ['horarios'], destaques: ['itens'], galeria: ['fotos'], depoimentos: ['itens'], faq: ['itens'] };

function validarItens(itens, quantidade, nome) {
  if (!Array.isArray(itens) || itens.length !== quantidade) return `${nome}: informe exatamente ${quantidade} itens.`;
  for (let i = 0; i < itens.length; i++) {
    const item = itens[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return `${nome} ${i + 1} inválido.`;
  }
  return null;
}

function validarUrl(valor, rotulo) {
  if (!valor) return null;
  try {
    const url = new URL(valor);
    if (url.protocol === 'http:' || url.protocol === 'https:') return null;
  } catch { }
  return `${rotulo}: use um link http(s) válido.`;
}

function horarioValido(texto) {
  const t = texto.trim();
  if (/^fechado$/i.test(t)) return true;
  const m = t.match(/^(\d{1,2}):(\d{2})\s*[–—-]\s*(\d{1,2}):(\d{2})$/);
  if (!m) return false;
  const a = Number(m[1]) * 60 + Number(m[2]);
  const b = Number(m[3]) * 60 + Number(m[4]);
  return Number(m[1]) < 24 && Number(m[2]) < 60 && Number(m[3]) < 24 && Number(m[4]) < 60 && b > a;
}

// Guard: chaves perigosas de prototype pollution
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasDangerousKeys(obj, path = '') {
  if (!obj || typeof obj !== 'object') return false;
  for (const key of Object.keys(obj)) {
    if (DANGEROUS_KEYS.has(key)) return true;
    if (obj[key] && typeof obj[key] === 'object' && !Array.isArray(obj[key])) {
      if (hasDangerousKeys(obj[key], `${path}.${key}`)) return true;
    }
  }
  return false;
}

// Limites de profundidade e tamanho para JSON aninhado
const MAX_DEPTH = 6;
const MAX_STRING_LENGTH = 5000;
const MAX_ARRAY_LENGTH = 50;
const MAX_OBJECT_KEYS = 100;

function checkDepthAndLimits(obj, depth = 0) {
  if (depth > MAX_DEPTH) return 'Profundidade máxima do JSON excedida.';
  if (Array.isArray(obj)) {
    if (obj.length > MAX_ARRAY_LENGTH) return 'Array muito grande (máx. 50 itens).';
    for (const item of obj) {
      const err = checkDepthAndLimits(item, depth + 1);
      if (err) return err;
    }
  } else if (obj && typeof obj === 'object') {
    const keys = Object.keys(obj);
    if (keys.length > MAX_OBJECT_KEYS) return 'Objeto com muitas chaves (máx. 100).';
    for (const key of keys) {
      const val = obj[key];
      if (typeof val === 'string' && val.length > MAX_STRING_LENGTH) return `String muito longa (máx. ${MAX_STRING_LENGTH}).`;
      const err = checkDepthAndLimits(val, depth + 1);
      if (err) return err;
    }
  }
  return null;
}

function validateConteudo(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'O conteúdo deve ser um objeto JSON.';
  if (hasDangerousKeys(data)) return 'Chave inválida no payload (prototype pollution).';
  const depthErr = checkDepthAndLimits(data);
  if (depthErr) return depthErr;

  for (const key of Object.keys(data)) {
    if (!Object.prototype.hasOwnProperty.call(CONTEUDO_SCHEMA, key)) return `Seção desconhecida: "${key}".`;
  }
  for (const [section, keys] of Object.entries(CONTEUDO_SCHEMA)) {
    const block = data[section];
    if (!block || typeof block !== 'object' || Array.isArray(block)) return `Seção "${section}" ausente ou inválida.`;
    const arrays = CONTEUDO_ARRAYS[section] || [];
    for (const key of Object.keys(block)) {
      if (!Object.prototype.hasOwnProperty.call(keys, key) && !arrays.includes(key)) return `Campo desconhecido: "${section}.${key}".`;
    }
    for (const [key, max] of Object.entries(keys)) {
      const value = block[key];
      if (typeof value !== 'string') return `Campo "${section}.${key}" inválido.`;
      if (!value.trim() && !CONTEUDO_OPCIONAIS.has(`${section}.${key}`)) return `Preencha o campo "${section}.${key}".`;
      if (value.length > max) return `Campo "${section}.${key}" muito longo (máx. ${max}).`;
    }
  }

  const digitos = data.restaurante.telefone.replace(/\D/g, '');
  if (digitos.length < 10 || digitos.length > 13) return 'Telefone/WhatsApp inválido: informe DDD + número.';
  let erro = validarItens(data.restaurante.horarios, 7, 'Horários');
  if (erro) return erro;
  for (let i = 0; i < 7; i++) {
    const h = data.restaurante.horarios[i];
    if (typeof h.dia !== 'string' || !h.dia.trim() || h.dia.length > 40) return `Horário ${i + 1}: informe o dia.`;
    if (typeof h.horario !== 'string' || !horarioValido(h.horario)) {
      return `Horário ${i + 1} (${h.dia}): use "11:00–17:00" ou "Fechado".`;
    }
  }

  erro = validarItens(data.destaques.itens, 3, 'Destaques');
  if (erro) return erro;
  for (let i = 0; i < 3; i++) {
    const item = data.destaques.itens[i];
    for (const [campo, max] of [['titulo', 80], ['descricao', 300], ['mensagemWhatsapp', 300]]) {
      if (typeof item[campo] !== 'string' || !item[campo].trim()) return `Destaque ${i + 1}: preencha "${campo}".`;
      if (item[campo].length > max) return `Destaque ${i + 1}: "${campo}" muito longo (máx. ${max}).`;
    }
  }

  erro = validarItens(data.galeria.fotos, 6, 'Galeria');
  if (erro) return erro;
  for (let i = 0; i < 6; i++) {
    const foto = data.galeria.fotos[i];
    if (typeof foto.legenda !== 'string' || !foto.legenda.trim() || foto.legenda.length > 140) {
      return `Galeria: legenda da foto ${i + 1} inválida (até 140 caracteres).`;
    }
  }

  erro = validarItens(data.depoimentos.itens, 3, 'Depoimentos');
  if (erro) return erro;
  let depoimentos = 0;
  for (let i = 0; i < 3; i++) {
    const d = data.depoimentos.itens[i];
    if (typeof d.nome !== 'string' || typeof d.nota !== 'string' || typeof d.texto !== 'string') return `Depoimento ${i + 1}: campos inválidos.`;
    const nome = d.nome.trim();
    const texto = d.texto.trim();
    const nota = d.nota.trim();
    if (!nome && !texto) continue;
    if (!nome || !texto || !/^[1-5]$/.test(nota)) return `Depoimento ${i + 1}: preencha nome, nota (1 a 5) e texto.`;
    if (nome.length > 80 || texto.length > 600) return `Depoimento ${i + 1}: nome ou texto muito longo (máx. 80 e 600).`;
    depoimentos++;
  }
  if (!depoimentos) return 'Depoimentos: preencha pelo menos 1 depoimento real do Google.';
  erro = validarUrl(data.depoimentos.link.trim(), 'Link das avaliações do Google');
  if (erro) return erro;

  erro = validarItens(data.faq.itens, 7, 'FAQ');
  if (erro) return erro;
  let perguntas = 0;
  for (let i = 0; i < 7; i++) {
    const item = data.faq.itens[i];
    if (typeof item.pergunta !== 'string' || typeof item.resposta !== 'string') return `FAQ ${i + 1}: campos inválidos.`;
    const pergunta = item.pergunta.trim();
    const resposta = item.resposta.trim();
    if (!pergunta && !resposta) continue;
    if (!pergunta || !resposta) return `FAQ ${i + 1}: preencha a pergunta e a resposta (ou deixe as duas vazias).`;
    if (pergunta.length > 200 || resposta.length > 800) return `FAQ ${i + 1}: pergunta (máx. 200) ou resposta (máx. 800) muito longa.`;
    perguntas++;
  }
  if (perguntas < 5 || perguntas > 7) return 'FAQ: preencha entre 5 e 7 perguntas.';

  erro = validarUrl(data.localizacao.mapaLink.trim(), 'Link do Google Maps');
  if (erro) return erro;

  return null;
}

async function handler(req, res) {
  const url = req.url.split('?')[0];

  // LOGIN LOCAL (senha) - só se TOTP não configurado
  if (url === '/api/login' && req.method === 'POST') {
    const ip = authManager.getClientIp(req);
    if (isGloballyBlocked()) {
      sendJson(res, 429, { error: 'Limite global excedido. Tente novamente em 1 minuto.' });
      return;
    }
    if (authManager.totpConfigured()) {
      sendJson(res, 403, { error: 'Login por senha desativado. Use o código do autenticador.' });
      return;
    }
    try {
      const body = await readBody(req, MAX_JSON_BYTES);
      const data = JSON.parse(body.toString() || '{}');
      const user = (data.user || '').trim();
      const pass = data.password || '';

      const bcrypt = require('bcryptjs');
      if (!bcrypt || !process.env.ADMIN_PASSWORD_HASH) {
        sendJson(res, 500, { error: 'Servidor sem bcrypt ou hash configurado no .env' });
        return;
      }
      const attempt = await authManager.registerAttempt(ip);
      if (attempt.blocked) {
        sendJson(res, 429, { error: `Muitas tentativas. Tente novamente em ${authManager.loginBlockMinutes} minutos.` });
        return;
      }
      if (user !== process.env.ADMIN_USER || !bcrypt.compareSync(pass, process.env.ADMIN_PASSWORD_HASH)) {
        recordGlobalFailure();
        // Backoff exponencial simples
        const delay = Math.min(100 * Math.pow(2, attempt.count), 2000);
        sendJson(res, 401, {
          error: 'Usuário ou senha incorretos',
          remaining: attempt.remaining,
          retryAfter: delay
        });
        return;
      }

      await authManager.resetAttempts(ip);
      const token = authManager.createToken({ user, role: 'admin' });
      authManager.setAuthCookie(res, token, req);
      sendJson(res, 200, { ok: true });
    } catch {
      sendJson(res, 400, { error: 'Requisição inválida' });
    }
    return;
  }

  // LOGIN POR AUTENTICADOR (TOTP)
  if (url === '/api/auth/status' && req.method === 'GET') {
    sendJson(res, 200, { method: authManager.totpConfigured() ? 'totp' : 'password' });
    return;
  }

  if (url === '/api/auth/totp' && req.method === 'POST') {
    const ip = authManager.getClientIp(req);
    if (isGloballyBlocked()) {
      sendJson(res, 429, { error: 'Limite global excedido. Tente novamente em 1 minuto.' });
      return;
    }
    try {
      const body = await readBody(req, MAX_JSON_BYTES);
      const data = JSON.parse(body.toString() || '{}');
      const code = String(data.code || '').trim();

      if (!authManager.totpConfigured()) {
        sendJson(res, 400, { error: 'Login por autenticador desativado no servidor.' });
        return;
      }
      const attempt = await authManager.registerAttempt(ip);
      if (attempt.blocked) {
        sendJson(res, 429, { error: `Muitas tentativas. Tente novamente em ${authManager.loginBlockMinutes} minutos.` });
        return;
      }
      if (await authManager.verifyTotpCode(code)) {
        await authManager.resetAttempts(ip);
        const token = authManager.createToken({ user: process.env.ADMIN_USER || 'admin', role: 'admin', method: 'totp' });
        authManager.setAuthCookie(res, token, req);
        sendJson(res, 200, { ok: true });
        return;
      }

      recordGlobalFailure();
      const delay = Math.min(100 * Math.pow(2, attempt.count), 2000);
      sendJson(res, 401, {
        error: 'Código inválido ou expirado',
        remaining: attempt.remaining,
        retryAfter: delay
      });
    } catch {
      sendJson(res, 400, { error: 'Requisição inválida' });
    }
    return;
  }

  // --- ROTAS ADMIN (ocultas em /jk) ---
  const ADMIN_PATH = '/jk';

  // Redirects: rotas antigas de admin -> /
  // Não redireciona arquivos estáticos (/admin/admin.js, /admin/*.css, etc.)
  const isAdminRoute = url === '/admin' || url === '/admin/' || url === '/admin/index.html' || url === '/admin/login.html' || (url === '/admin/logout' && req.method === 'POST');
  if (isAdminRoute || url === '/login' || url === '/login/') {
    res.writeHead(302, { Location: '/' });
    res.end();
    return;
  }

  // /jk/login -> serve login.html
  if (url === `${ADMIN_PATH}/login` || url === `${ADMIN_PATH}/login/`) {
    serveFile(res, path.join(PUBLIC_DIR, 'admin', 'login.html'));
    return;
  }

  // /jk/admin -> serve admin.html (protegido)
  if (url === `${ADMIN_PATH}/admin` || url === `${ADMIN_PATH}/admin/`) {
    const payload = await authManager.verifyToken(req);
    if (!payload) {
      res.writeHead(302, { Location: `${ADMIN_PATH}/login` });
      res.end();
      return;
    }
    serveFile(res, path.join(PUBLIC_DIR, 'admin', 'index.html'));
    return;
  }

  // /jk/logout
  if (url === `${ADMIN_PATH}/logout` && req.method === 'POST') {
    await authManager.revokeToken(req);
    authManager.clearAuthCookie(res, req);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (url === '/api/me' && req.method === 'GET') {
    const payload = await authManager.verifyToken(req);
    if (!payload) { sendJson(res, 401, { error: 'Não autenticado' }); return; }
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 200, { user: payload.user || payload.name });
    return;
  }

  if (url === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, { ok: true });
    return;
  }

  // --- APIs PÚBLICAS ---
  if (url === '/api/conteudo' && req.method === 'GET') {
    try {
      const data = await getConteudo();
      if (!data) return sendJson(res, 404, { error: 'conteudo não encontrado' });
      const version = data.versao || Date.now();
      const etag = `"${version}"`;
      // Se cliente tem versão igual -> 304
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { 'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300', ETag: etag });
        res.end();
        return;
      }
      res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=300');
      res.setHeader('ETag', etag);
      sendJson(res, 200, data);
    } catch (e) {
      console.error('/api/conteudo error:', e);
      sendJson(res, 500, { error: 'Erro interno do servidor' });
    }
    return;
  }

  if (url === '/api/cardapio' && req.method === 'GET') {
    try {
      const data = await getCardapio();
      if (!data) return sendJson(res, 404, { error: 'cardapio não encontrado' });
      const version = data.versao || Date.now();
      const etag = `"${version}"`;
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { 'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300', ETag: etag });
        res.end();
        return;
      }
      res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=300');
      res.setHeader('ETag', etag);
      sendJson(res, 200, data);
    } catch (e) {
      console.error('/api/cardapio error:', e);
      sendJson(res, 500, { error: 'Erro interno do servidor' });
    }
    return;
  }

  if (url === '/api/imagens' && req.method === 'GET') {
    try {
      const imgMap = await getImagens();
      // Version baseada no conteúdo das imagens (hash simples)
      const version = Object.keys(imgMap).length + '_' + JSON.stringify(imgMap).length;
      const etag = `"${version}"`;
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { 'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300', ETag: etag });
        res.end();
        return;
      }
      res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=300');
      res.setHeader('ETag', etag);
      sendJson(res, 200, imgMap);
    } catch (e) {
      console.error('/api/imagens error:', e);
      sendJson(res, 500, { error: 'Erro interno do servidor' });
    }
    return;
  }

  // --- ADMIN APIs ---
  // PUT /api/conteudo — admin salva textos + preserva imagens existentes
  if (url === '/api/conteudo' && req.method === 'PUT') {
    if (!(await requireAuthWithOrigin(req, res))) return;
    try {
      const body = await readBody(req, MAX_JSON_BYTES);
      const data = JSON.parse(body.toString() || '{}');
      const error = validateConteudo(data);
      if (error) { sendJson(res, 400, { error }); return; }
      // Merge: preserva imagens existentes do Firestore
      const existing = await getConteudo();
      const imagensExistentes = existing ? existing.imagens : {};
      const merged = { ...data, imagens: { ...imagensExistentes, ...(data.imagens || {}) } };
      const saved = await saveConteudo(merged);
      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, 200, { ok: true, versao: saved?.versao });
    } catch (e) {
      console.error('/api/conteudo PUT error:', e);
      const status = e.message === 'too_large' ? 413 : 500;
      const msg = status === 413 ? 'Arquivo maior que 256 KB' : 'Erro interno do servidor';
      sendJson(res, status, { error: msg });
    }
    return;
  }

  // PUT /api/cardapio — admin salva cardápio
  if (url === '/api/cardapio' && req.method === 'PUT') {
    if (!(await requireAuthWithOrigin(req, res))) return;
    try {
      const body = await readBody(req, MAX_JSON_BYTES);
      const data = JSON.parse(body.toString() || '{}');
      const error = validateCardapio(data);
      if (error) { sendJson(res, 400, { error }); return; }
      // Deletar imagens órfãs do cardápio antigo
      const existing = await getCardapio();
      const oldImages = new Set();
      if (existing) {
        for (const cat of Object.values(existing)) {
          if (cat && typeof cat === 'object') {
            for (const item of Object.values(cat)) {
              if (item?.imagem) oldImages.add(item.imagem);
            }
          }
        }
      }
      const newImages = new Set();
      for (const cat of Object.values(data)) {
        if (cat && typeof cat === 'object') {
          for (const item of Object.values(cat)) {
            if (item?.imagem) newImages.add(item.imagem);
          }
        }
      }
      for (const oldUrl of oldImages) {
        if (!newImages.has(oldUrl)) {
          await deleteImage(oldUrl);
        }
      }
      const saved = await saveCardapio(data);
      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, 200, { ok: true, versao: saved?.versao });
    } catch (e) {
      console.error('/api/cardapio PUT error:', e);
      const status = e.message === 'too_large' ? 413 : 500;
      const msg = status === 413 ? 'Arquivo maior que 256 KB' : 'Erro interno do servidor';
      sendJson(res, status, { error: msg });
    }
    return;
  }

  // POST /api/upload — upload de foto do site (hero, prato, galeria, logo)
  if (url === '/api/upload' && req.method === 'POST') {
    if (!(await requireAuthWithOrigin(req, res))) return;
    const boundary = readMultipartReq(req, res);
    if (!boundary) return;
    const buffer = await readUploadBody(req, res);
    if (!buffer) return;
    try {
      const parsed = parseMultipart(buffer, boundary);
      const filename = (parsed.fields.filename || '').trim();
      const file = parsed.file;
      if (!filename || !file) { sendJson(res, 400, { error: 'Arquivo ou nome não fornecido' }); return; }
      if (!SITE_PHOTOS.has(filename)) {
        sendJson(res, 400, { error: 'Foto não permitida.' });
        return;
      }
      if (file.data.length > MAX_IMAGE_BYTES) { sendJson(res, 400, { error: 'Arquivo maior que 2 MB.' }); return; }
      const valid = await validateUpload(file.data);
      if (!valid.ok) { sendJson(res, 400, { error: valid.error }); return; }

      // Processar imagem
      let sizeKey = 'prato';
      if (filename.startsWith('hero')) sizeKey = 'hero';
      else if (filename.startsWith('logo')) sizeKey = 'logo';
      const webpBuffer = await processImage(file.data, sizeKey);

      // Deletar imagem antiga do mesmo slot (se houver)
      const existing = await getConteudo();
      const oldUrl = existing?.imagens?.[filename];
      if (oldUrl) await deleteImage(oldUrl);

      // Upload Supabase
      const destPath = `site/${imageKey(filename, webpBuffer)}`;
      const publicUrl = await uploadImage(webpBuffer, destPath);

      // Atualizar mapa de imagens no Firestore
      const updated = await updateImagens({ [filename]: publicUrl });

      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, 200, { ok: true, filename, url: publicUrl });
    } catch (e) {
      console.error('/api/upload error:', e);
      sendJson(res, 500, { error: 'Erro interno do servidor' });
    }
    return;
  }

  // POST /api/cardapio/upload — upload de imagem do cardápio
  if (url === '/api/cardapio/upload' && req.method === 'POST') {
    if (!(await requireAuthWithOrigin(req, res))) return;
    const boundary = readMultipartReq(req, res);
    if (!boundary) return;
    const buffer = await readUploadBody(req, res);
    if (!buffer) return;
    try {
      const parsed = parseMultipart(buffer, boundary);
      const file = parsed.file;
      const requested = parsed.fields.filename || (file && file.filename) || '';
      if (!file || !requested) { sendJson(res, 400, { error: 'Arquivo não fornecido' }); return; }
      if (file.data.length > MAX_IMAGE_BYTES) { sendJson(res, 400, { error: 'Arquivo maior que 2 MB.' }); return; }
      const valid = await validateUpload(file.data);
      if (!valid.ok) { sendJson(res, 400, { error: valid.error }); return; }

      // Processar para cardápio (640x480)
      const webpBuffer = await processImage(file.data, 'cardapio');

      const filename = imageKey(`prato-${crypto.randomUUID().slice(0, 6)}.webp`, webpBuffer);
      const publicUrl = await uploadImage(webpBuffer, `cardapio/${filename}`);

      // Retornar path no formato que o front espera
      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, 200, { ok: true, path: publicUrl });
    } catch (e) {
      console.error('/api/cardapio/upload error:', e);
      sendJson(res, 500, { error: 'Erro interno do servidor' });
    }
    return;
  }

  // Rota antiga /admin removida (agora usa /jk/admin)

  // Bloquear acesso direto a rotas de admin (login, index), mas permitir assets estáticos (/admin/admin.js, /admin/*.css, etc.)
  if (url.startsWith('/admin/')) {
    const ext = path.extname(url);
    if (!ext || ext === '.html') {
      res.writeHead(302, { Location: '/' });
      res.end();
      return;
    }
    // Assets com extensão conhecida (.js, .css, .png, etc.) passam para o static serving abaixo
  }

  if (url === '/cardapio' || url === '/cardapio/' || url === '/cardapio.html') {
    serveFile(res, path.join(PUBLIC_DIR, 'cardapio.html'));
    return;
  }

  if (url === '/privacidade' || url === '/privacidade/' || url === '/privacidade.html') {
    serveFile(res, path.join(PUBLIC_DIR, 'privacidade.html'));
    return;
  }

  if (url.startsWith('/api/')) {
    sendJson(res, 404, { error: 'Rota não encontrada' });
    return;
  }

  let filePath;
  if (url === '/' || url === '') {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  } else {
    const cleanUrl = sanitizeStaticPath(url);
    if (!cleanUrl) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('400 - URL inválida');
      return;
    }
    filePath = path.join(PUBLIC_DIR, cleanUrl);
  }

  fs.stat(filePath, (err, stats) => {
    if (!err && stats.isFile()) {
      serveFile(res, filePath);
    } else {
      const ext = path.extname(filePath);
      if (ext === '' || ext === '.html') {
        serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 - Arquivo não encontrado');
      }
    }
  });
}

if (require.main === module) {
  // Terminação TLS/HTTPS é feita na borda pela Vercel; servidor local HTTP é esperado para dev.
  // nosemgrep: problem-based-packs.insecure-transport.js-node.using-http-server.using-http-server
  http.createServer(handler).listen(PORT, () => {
    console.log(`Servidor rodando em http://localhost:${PORT}`);
  });
}

module.exports = handler;