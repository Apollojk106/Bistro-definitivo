const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = 3000;
const PUBLIC_DIR = path.join(__dirname, 'site');
const IMAGES_DIR = path.join(PUBLIC_DIR, 'images');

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
  '.eot': 'application/vnd.ms-fontobject',
};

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

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = req.url;

  if (url === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (url === '/api/upload' && req.method === 'POST') {
    const contentType = req.headers['content-type'] || '';

    if (!contentType.includes('multipart/form-data')) {
      sendJson(res, 400, { error: 'Content-Type deve ser multipart/form-data' });
      return;
    }

    const boundary = contentType.split('boundary=')[1];
    if (!boundary) {
      sendJson(res, 400, { error: 'Boundary não encontrado' });
      return;
    }

    const body = [];
    req.on('data', (chunk) => body.push(chunk));

    req.on('end', () => {
      try {
        const buffer = Buffer.concat(body);
        const parsed = parseMultipart(buffer, boundary);
        const filename = parsed.fields.filename;
        const file = parsed.file;

        if (!filename || !file) {
          sendJson(res, 400, { error: 'Arquivo ou nome do arquivo não fornecido' });
          return;
        }

        const ext = path.extname(filename).toLowerCase();
        const allowedTypes = ['image/webp', 'image/jpeg', 'image/png', 'image/gif'];
        const allowedExts = ['.webp', '.jpg', '.jpeg', '.png', '.gif'];

        if (!allowedTypes.includes(file.contentType) && !allowedExts.includes(ext)) {
          sendJson(res, 400, { error: 'Formato não permitido. Use WebP, JPEG ou PNG.' });
          return;
        }

        const maxSize = 2 * 1024 * 1024;
        if (file.data.length > maxSize) {
          sendJson(res, 400, { error: 'O arquivo é muito grande. O limite máximo é 2 MB.' });
          return;
        }

        const safeFilename = path.basename(filename);
        const destPath = path.join(IMAGES_DIR, safeFilename);

        fs.mkdirSync(IMAGES_DIR, { recursive: true });
        fs.writeFileSync(destPath, file.data);

        console.log(`✅ Foto atualizada: ${safeFilename} (${file.data.length} bytes)`);
        sendJson(res, 200, { ok: true, filename: safeFilename, size: file.data.length });
      } catch (err) {
        console.error('Erro no upload:', err);
        sendJson(res, 500, { error: 'Erro interno no servidor' });
      }
    });

    return;
  }

  if (url.startsWith('/images/')) {
    const relativePath = url.replace('/images/', '');
    const filePath = path.join(IMAGES_DIR, relativePath);
    serveFile(res, filePath);
    return;
  }
   
  if (url === '/' || url === '/') {
    const filePath = path.join(PUBLIC_DIR, 'index.html');
    serveFile(res, filePath);
    return;
  }

  if (url === '/admin' || url === '/admin/') {
    const filePath = path.join(PUBLIC_DIR, 'admin', 'index.html');
    serveFile(res, filePath);
    return;
  }

  if (url.startsWith('/admin/')) {
    const filePath = path.join(PUBLIC_DIR, url);
    serveFile(res, filePath);
    return;
  }

  let filePath;
  if (url === '/' || url === '') {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  } else {
    filePath = path.join(PUBLIC_DIR, url);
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
});

server.listen(PORT, () => {
  console.log(`Servidor rodando em http://localhost:${PORT}`);
  console.log(`Site principal: http://localhost:${PORT}/`);
  console.log(`Painel admin: http://localhost:${PORT}/admin`);
  console.log(`API Health: http://localhost:${PORT}/api/health`);
  console.log(`API Upload: POST http://localhost:${PORT}/api/upload`);
  console.log('Pressione Ctrl+C para parar');
});