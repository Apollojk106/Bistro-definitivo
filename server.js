const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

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

let bcrypt = null;
try { bcrypt = require('bcryptjs'); } catch { }

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'site');
const IMAGES_DIR = path.join(PUBLIC_DIR, 'images');
const CARDAPIO_DIR = path.join(PUBLIC_DIR, 'admin', 'cardapio');
const CARDAPIO_FILE = path.join(CARDAPIO_DIR, 'cardapio.json');
const CARDAPIO_IMAGES_DIR = path.join(CARDAPIO_DIR, 'imagens');
const CONTEUDO_FILE = path.join(PUBLIC_DIR, 'admin', 'conteudo.json');
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH || '';
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-secret';
const JWT_EXPIRES = process.env.JWT_EXPIRES || '12h';
const LOGIN_MAX_ATTEMPTS = parseInt(process.env.LOGIN_MAX_ATTEMPTS || '5', 10);
const LOGIN_BLOCK_MINUTES = parseInt(process.env.LOGIN_BLOCK_MINUTES || '15', 10);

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

// Controle de tentativas por IP (em memória)
const loginAttempts = new Map(); // ip -> { count, blockedUntil }

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

function isBlocked(ip) {
  const entry = loginAttempts.get(ip);
  if (!entry) return false;
  if (entry.blockedUntil && Date.now() < entry.blockedUntil) return true;
  if (entry.blockedUntil && Date.now() >= entry.blockedUntil) {
    loginAttempts.delete(ip);
    return false;
  }
  return false;
}

function registerFail(ip) {
  const entry = loginAttempts.get(ip) || { count: 0, blockedUntil: 0 };
  entry.count++;
  if (entry.count >= LOGIN_MAX_ATTEMPTS) {
    entry.blockedUntil = Date.now() + LOGIN_BLOCK_MINUTES * 60 * 1000;
  }
  loginAttempts.set(ip, entry);
}

function resetAttempts(ip) {
  loginAttempts.delete(ip);
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function serveFile(res, filePath) {
  const resolved = path.resolve(filePath);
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

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > -1) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function verifyToken(req) {
  const cookies = parseCookies(req);
  const token = cookies.token;
  if (!token) return null;
  try {
    const payload = jwt.verify(token, SESSION_SECRET);
    return payload;
  } catch {
    return null;
  }
}

function requireAuth(req, res) {
  const payload = verifyToken(req);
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
const ALLOWED_UPLOAD_EXTS = ['.webp', '.jpg', '.jpeg', '.png', '.gif'];
const SITE_PHOTOS = new Set([
  'hero.webp',
  'prato-1.webp', 'prato-2.webp', 'prato-3.webp',
  'galeria-1.webp', 'galeria-2.webp', 'galeria-3.webp',
  'galeria-4.webp', 'galeria-5.webp', 'galeria-6.webp',
]);

function normalizeExt(ext) {
  return ext === '.jpeg' ? '.jpg' : ext;
}

// Detecta o formato real pelo conteúdo (não confia só na extensão enviada).
function detectImageExt(data) {
  if (!data || data.length < 12) return null;
  if (data[0] === 0xFF && data[1] === 0xD8 && data[2] === 0xFF) return '.jpg';
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4E && data[3] === 0x47) return '.png';
  if (data.slice(0, 4).toString('latin1') === 'RIFF' && data.slice(8, 12).toString('latin1') === 'WEBP') return '.webp';
  if (data.slice(0, 4).toString('latin1') === 'GIF8') return '.gif';
  return null;
}

function readMultipart(req, res) {
  const contentType = req.headers['content-type'] || '';
  if (!contentType.includes('multipart/form-data')) {
    sendJson(res, 400, { error: 'Content-Type deve ser multipart/form-data' });
    return null;
  }
  const boundary = contentType.split('boundary=')[1];
  if (!boundary) { sendJson(res, 400, { error: 'Boundary não encontrado' }); return null; }
  return boundary;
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

// Estrutura do index: cada chave mapeia para o tamanho máximo do texto.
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
// Listas validadas à parte (horários e itens repetidos).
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

// Aceita "Fechado" ou "HH:MM–HH:MM" (com fim depois do início).
function horarioValido(texto) {
  const t = texto.trim();
  if (/^fechado$/i.test(t)) return true;
  const m = t.match(/^(\d{1,2}):(\d{2})\s*[–—-]\s*(\d{1,2}):(\d{2})$/);
  if (!m) return false;
  const a = Number(m[1]) * 60 + Number(m[2]);
  const b = Number(m[3]) * 60 + Number(m[4]);
  return Number(m[1]) < 24 && Number(m[2]) < 60 && Number(m[3]) < 24 && Number(m[4]) < 60 && b > a;
}

function validateConteudo(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'O conteúdo deve ser um objeto JSON.';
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

  // Restaurante: telefone/WhatsApp e horários por dia (0 = domingo … 6 = sábado).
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

  // Destaques: exatamente 3 pratos, cada um com sua mensagem de WhatsApp.
  erro = validarItens(data.destaques.itens, 3, 'Destaques');
  if (erro) return erro;
  for (let i = 0; i < 3; i++) {
    const item = data.destaques.itens[i];
    for (const [campo, max] of [['titulo', 80], ['descricao', 300], ['mensagemWhatsapp', 300]]) {
      if (typeof item[campo] !== 'string' || !item[campo].trim()) return `Destaque ${i + 1}: preencha "${campo}".`;
      if (item[campo].length > max) return `Destaque ${i + 1}: "${campo}" muito longo (máx. ${max}).`;
    }
  }

  // Galeria: 6 fotos fixas, legenda obrigatória (vira texto alternativo).
  erro = validarItens(data.galeria.fotos, 6, 'Galeria');
  if (erro) return erro;
  for (let i = 0; i < 6; i++) {
    const foto = data.galeria.fotos[i];
    if (typeof foto.legenda !== 'string' || !foto.legenda.trim() || foto.legenda.length > 140) {
      return `Galeria: legenda da foto ${i + 1} inválida (até 140 caracteres).`;
    }
  }

  // Depoimentos: 3 espaços; os vazios ficam ocultos, pelo menos 1 real preenchido.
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

  // FAQ: 7 espaços; entre 5 e 7 preenchidos (pergunta + resposta).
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

const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];

  // LOGIN
  if (url === '/api/login' && req.method === 'POST') {
    const ip = getClientIp(req);

    if (isBlocked(ip)) {
      sendJson(res, 429, { error: `Muitas tentativas. Tente novamente em ${LOGIN_BLOCK_MINUTES} minutos.` });
      return;
    }

    try {
      const body = await readBody(req, MAX_JSON_BYTES);
      const data = JSON.parse(body.toString() || '{}');
      const user = (data.user || '').trim();
      const pass = data.password || '';

      if (!bcrypt || !ADMIN_PASSWORD_HASH) {
        sendJson(res, 500, { error: 'Servidor sem bcrypt ou hash configurado no .env' });
        return;
      }
      if (user !== ADMIN_USER || !bcrypt.compareSync(pass, ADMIN_PASSWORD_HASH)) {
        registerFail(ip);
        const entry = loginAttempts.get(ip);
        const remaining = LOGIN_MAX_ATTEMPTS - (entry?.count || 0);
        sendJson(res, 401, {
          error: 'Usuário ou senha incorretos',
          remaining: remaining > 0 ? remaining : 0
        });
        return;
      }

      resetAttempts(ip);
      const token = jwt.sign({ user, role: 'admin' }, SESSION_SECRET, { expiresIn: JWT_EXPIRES });
      res.setHeader('Set-Cookie', `token=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${12 * 60 * 60}`);
      sendJson(res, 200, { ok: true });
    } catch (e) {
      sendJson(res, 400, { error: 'Requisição inválida' });
    }
    return;
  }

  if (url === '/login' || url === '/login/') {
    const loginPage = path.join(PUBLIC_DIR, 'admin', 'login.html');
    if (fs.existsSync(loginPage)) {
      serveFile(res, loginPage);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 - login.html não encontrado');
    }
    return;
  }

  if (url === '/admin/login' || url === '/admin/login.html') {
    const loginPage = path.join(PUBLIC_DIR, 'admin', 'login.html');
    serveFile(res, loginPage);
    return;
  }

  // LOGOUT
  if (url === '/admin/logout' && req.method === 'POST') {
    res.setHeader('Set-Cookie', 'token=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    sendJson(res, 200, { ok: true });
    return;
  }

  // SESSÃO ATUAL
  if (url === '/api/me' && req.method === 'GET') {
    const payload = verifyToken(req);
    if (!payload) { sendJson(res, 401, { error: 'Não autenticado' }); return; }
    sendJson(res, 200, { user: payload.user });
    return;
  }

  // HEALTH
  if (url === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, { ok: true });
    return;
  }

  // UPLOAD DAS FOTOS DO SITE (protegido; só os nomes usados pelo index)
  if (url === '/api/upload' && req.method === 'POST') {
    if (!requireAuth(req, res)) return;
    const boundary = readMultipart(req, res);
    if (!boundary) return;
    const buffer = await readUploadBody(req, res);
    if (!buffer) return;
    try {
      const parsed = parseMultipart(buffer, boundary);
      const filename = (parsed.fields.filename || '').trim();
      const file = parsed.file;
      if (!filename || !file) { sendJson(res, 400, { error: 'Arquivo ou nome não fornecido' }); return; }
      if (!SITE_PHOTOS.has(filename)) {
        sendJson(res, 400, { error: 'Foto não permitida. Envie apenas as fotos listadas no painel (hero.webp, prato-1..3.webp, galeria-1..6.webp).' });
        return;
      }
      if (file.data.length > MAX_IMAGE_BYTES) { sendJson(res, 400, { error: 'Arquivo maior que 2 MB.' }); return; }
      if (detectImageExt(file.data) !== '.webp') {
        sendJson(res, 400, { error: 'Envie uma imagem WebP válida (o painel converte automaticamente).' });
        return;
      }
      fs.mkdirSync(IMAGES_DIR, { recursive: true });
      fs.writeFileSync(path.join(IMAGES_DIR, filename), file.data);
      console.log(`✅ Foto atualizada: ${filename}`);
      sendJson(res, 200, { ok: true, filename, size: file.data.length });
    } catch (e) {
      sendJson(res, 500, { error: 'Erro interno no upload' });
    }
    return;
  }

  // CARDÁPIO (protegido)
  if (url === '/api/cardapio' && req.method === 'PUT') {
    if (!requireAuth(req, res)) return;
    try {
      const body = await readBody(req, MAX_JSON_BYTES);
      const data = JSON.parse(body.toString() || '{}');
      const error = validateCardapio(data);
      if (error) { sendJson(res, 400, { error }); return; }
      fs.mkdirSync(CARDAPIO_DIR, { recursive: true });
      fs.writeFileSync(CARDAPIO_FILE, JSON.stringify(data, null, 2) + '\n');
      sendJson(res, 200, { ok: true });
    } catch (e) {
      sendJson(res, e.message === 'too_large' ? 413 : 400, { error: e.message === 'too_large' ? 'Conteúdo grande demais.' : 'JSON inválido' });
    }
    return;
  }

  if (url === '/api/conteudo' && req.method === 'PUT') {
    if (!requireAuth(req, res)) return;
    try {
      const body = await readBody(req, MAX_JSON_BYTES);
      const data = JSON.parse(body.toString() || '{}');
      const error = validateConteudo(data);
      if (error) { sendJson(res, 400, { error }); return; }
      fs.mkdirSync(path.dirname(CONTEUDO_FILE), { recursive: true });
      fs.writeFileSync(CONTEUDO_FILE, JSON.stringify(data, null, 2) + '\n');
      sendJson(res, 200, { ok: true });
    } catch (e) {
      sendJson(res, e.message === 'too_large' ? 413 : 400, { error: e.message === 'too_large' ? 'Conteúdo grande demais.' : 'JSON inválido' });
    }
    return;
  }

  if (url === '/api/cardapio/upload' && req.method === 'POST') {
    if (!requireAuth(req, res)) return;
    const boundary = readMultipart(req, res);
    if (!boundary) return;
    const buffer = await readUploadBody(req, res);
    if (!buffer) return;
    try {
      const parsed = parseMultipart(buffer, boundary);
      const file = parsed.file;
      const requested = parsed.fields.filename || (file && file.filename) || '';
      if (!file || !requested) { sendJson(res, 400, { error: 'Arquivo não fornecido' }); return; }
      const ext = path.extname(requested).toLowerCase();
      if (!ALLOWED_UPLOAD_EXTS.includes(ext)) {
        sendJson(res, 400, { error: 'Formato não permitido. Use WebP, JPEG, PNG ou GIF.' });
        return;
      }
      if (file.data.length > MAX_IMAGE_BYTES) {
        sendJson(res, 400, { error: 'Arquivo maior que 2 MB.' });
        return;
      }
      if (normalizeExt(detectImageExt(file.data)) !== normalizeExt(ext)) {
        sendJson(res, 400, { error: 'O arquivo não corresponde ao formato informado.' });
        return;
      }
      const base = path.basename(requested, ext).replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
      const safeFilename = base + ext;
      fs.mkdirSync(CARDAPIO_IMAGES_DIR, { recursive: true });
      fs.writeFileSync(path.join(CARDAPIO_IMAGES_DIR, safeFilename), file.data);
      sendJson(res, 200, { ok: true, path: `/admin/cardapio/imagens/${safeFilename}` });
    } catch (e) {
      sendJson(res, 500, { error: 'Erro interno no upload' });
    }
    return;
  }

  // ADMIN: exige JWT; sem JWT → tela de login
  if (url === '/admin' || url === '/admin/' || url === '/admin/index.html') {
    const payload = verifyToken(req);
    const loginPage = path.join(PUBLIC_DIR, 'admin', 'login.html');
    const adminPage = path.join(PUBLIC_DIR, 'admin', 'index.html');
    if (!payload) {
      if (fs.existsSync(loginPage)) serveFile(res, loginPage);
      else serveFile(res, adminPage);
    } else {
      serveFile(res, adminPage);
    }
    return;
  }

  if (url.startsWith('/admin/')) {
    serveFile(res, path.join(PUBLIC_DIR, url));
    return;
  }

  // CARDÁPIO PÚBLICO
  if (url === '/cardapio' || url === '/cardapio/' || url === '/cardapio.html') {
    serveFile(res, path.join(PUBLIC_DIR, 'cardapio.html'));
    return;
  }

  // POLÍTICA DE PRIVACIDADE
  if (url === '/privacidade' || url === '/privacidade/' || url === '/privacidade.html') {
    serveFile(res, path.join(PUBLIC_DIR, 'privacidade.html'));
    return;
  }

  // SITE PÚBLICO
  let filePath;
  if (url === '/' || url === '') filePath = path.join(PUBLIC_DIR, 'index.html');
  else filePath = path.join(PUBLIC_DIR, url);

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
});

server.listen(PORT, () => {
  console.log(`Servidor rodando em http://localhost:${PORT}`);
  console.log(`Site: http://localhost:${PORT}/`);
  console.log(`Admin (JWT): http://localhost:${PORT}/admin`);
  console.log(`Login: http://localhost:${PORT}/admin/login.html`);
  console.log(`Rate limit: ${LOGIN_MAX_ATTEMPTS} tentativas por IP / bloqueio de ${LOGIN_BLOCK_MINUTES} min`);
});