const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Carrega .env manualmente (sem dotenv)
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
try { bcrypt = require('bcryptjs'); } catch {}

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'site');
const IMAGES_DIR = path.join(PUBLIC_DIR, 'admin', 'images');
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH || '';
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-secret';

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

const sessions = new Map(); // token -> { user, exp }

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function serveFile(res, filePath) {
  fs.readFile(filePath, (err, content) => {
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
    if (['.webp', '.jpg', '.jpeg', '.png', '.gif'].includes(ext)) {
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

function createSession(user) {
  const token = crypto.randomBytes(32).toString('hex');
  const exp = Date.now() + 12 * 60 * 60 * 1000; // 12h
  sessions.set(token, { user, exp });
  return token;
}

function getSession(req) {
  const cookies = parseCookies(req);
  const token = cookies.session;
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  if (Date.now() > s.exp) { sessions.delete(token); return null; }
  return { ...s, token };
}

function requireAuth(req, res) {
  const s = getSession(req);
  if (!s) {
    sendJson(res, 401, { error: 'Não autenticado' });
    return null;
  }
  return s;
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

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

const server = http.createServer(async (req, res) => {
  const url = req.url;

  // API login
  if (url === '/api/login' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const data = JSON.parse(body.toString() || '{}');
      const user = (data.user || '').trim();
      const pass = data.password || '';

      if (!bcrypt || !ADMIN_PASSWORD_HASH) {
        sendJson(res, 500, { error: 'Servidor sem bcrypt ou hash configurado no .env' });
        return;
      }
      if (user !== ADMIN_USER || !bcrypt.compareSync(pass, ADMIN_PASSWORD_HASH)) {
        sendJson(res, 401, { error: 'Usuário ou senha incorretos' });
        return;
      }
      const token = createSession(user);
      res.setHeader('Set-Cookie', `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${12 * 60 * 60}`);
      sendJson(res, 200, { ok: true });
    } catch (e) {
      sendJson(res, 400, { error: 'Requisição inválida' });
    }
    return;
  }

  // API logout
  if (url === '/api/logout' && req.method === 'POST') {
    const s = getSession(req);
    if (s) sessions.delete(s.token);
    res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    sendJson(res, 200, { ok: true });
    return;
  }

  // API sessão atual
  if (url === '/api/me' && req.method === 'GET') {
    const s = getSession(req);
    if (!s) { sendJson(res, 401, { error: 'Não autenticado' }); return; }
    sendJson(res, 200, { user: s.user });
    return;
  }

  // API health (livre)
  if (url === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, { ok: true });
    return;
  }

  // API upload (protegida)
  if (url === '/api/upload' && req.method === 'POST') {
    if (!requireAuth(req, res)) return;

    const contentType = req.headers['content-type'] || '';
    if (!contentType.includes('multipart/form-data')) {
      sendJson(res, 400, { error: 'Content-Type deve ser multipart/form-data' });
      return;
    }
    const boundary = contentType.split('boundary=')[1];
    if (!boundary) { sendJson(res, 400, { error: 'Boundary não encontrado' }); return; }

    const buffer = await readBody(req);
    try {
      const parsed = parseMultipart(buffer, boundary);
      const filename = parsed.fields.filename;
      const file = parsed.file;
      if (!filename || !file) { sendJson(res, 400, { error: 'Arquivo ou nome não fornecido' }); return; }

      const ext = path.extname(filename).toLowerCase();
      const allowedExts = ['.webp', '.jpg', '.jpeg', '.png', '.gif'];
      if (!allowedExts.includes(ext)) {
        sendJson(res, 400, { error: 'Formato não permitido. Use WebP, JPEG ou PNG.' });
        return;
      }
      const maxSize = 2 * 1024 * 1024;
      if (file.data.length > maxSize) {
        sendJson(res, 400, { error: 'Arquivo maior que 2 MB.' });
        return;
      }
      const safeFilename = path.basename(filename);
      const destPath = path.join(IMAGES_DIR, safeFilename);
      fs.mkdirSync(IMAGES_DIR, { recursive: true });
      fs.writeFileSync(destPath, file.data);
      console.log(`✅ Foto atualizada: ${safeFilename}`);
      sendJson(res, 200, { ok: true, filename: safeFilename, size: file.data.length });
    } catch (e) {
      sendJson(res, 500, { error: 'Erro interno no upload' });
    }
    return;
  }

  // Imagens (livre, são públicas)
  if (url.startsWith('/admin/images/')) {
    const rel = url.replace('/admin/images/', '');
    serveFile(res, path.join(IMAGES_DIR, rel));
    return;
  }

  // Admin: só serve o HTML se houver sessão; senão serve a tela de login
  if (url === '/admin' || url === '/admin/' || url === '/admin/index.html') {
    const s = getSession(req);
    const loginPage = path.join(PUBLIC_DIR, 'admin', 'login.html');
    const adminPage = path.join(PUBLIC_DIR, 'admin', 'index.html');
    if (!s) {
      if (fs.existsSync(loginPage)) serveFile(res, loginPage);
      else serveFile(res, adminPage); // fallback
    } else {
      serveFile(res, adminPage);
    }
    return;
  }

  if (url.startsWith('/admin/')) {
    serveFile(res, path.join(PUBLIC_DIR, url));
    return;
  }

  // Site público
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
  console.log(`Admin (protegido): http://localhost:${PORT}/admin`);
  console.log(`Login: http://localhost:${PORT}/admin/login.html`);
});