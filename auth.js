const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { db, initError: firebaseInitError } = require('./src/firebase');

// otplib v13 ESM puro; import() dinmico evita ERR_REQUIRE_ESM no runtime da Vercel.
let otplibPromise = null;
function loadOtplib() {
  if (!otplibPromise) otplibPromise = import('otplib');
  return otplibPromise;
}

// Helper para acesso ao Firestore com fallback em memria
function hasFirestore() {
  return !!db && !firebaseInitError;
}

async function fsDelRateLimit(ip) {
  if (!hasFirestore()) return false;
  try {
    await db.collection('rate_limits').doc(ip).delete();
    return true;
  } catch (e) {
    console.warn('Firestore del rate_limit failed:', e.message);
    return false;
  }
}

const ALREADY_EXISTS = 6; // código gRPC do Firestore

// Usa create() atômico: só uma requisição consegue marcar o código como usado.
async function fsClaimTotp(code, ttlMs = 60000) {
  if (!hasFirestore()) return null;
  const ref = db.collection('totp_used').doc(code);
  const now = Date.now();
  const data = { usedAt: now, expiresAt: now + ttlMs };
  try {
    try {
      await ref.create(data);
    } catch (e) {
      if (e.code !== ALREADY_EXISTS) throw e;
      const snap = await ref.get();
      if (snap.exists && snap.data().expiresAt && snap.data().expiresAt < now) {
        await ref.delete();
        await ref.create(data);
      } else {
        return false;
      }
    }
    // Limpeza best-effort de códigos expirados
    try {
      const old = await db.collection('totp_used').where('expiresAt', '<', Date.now()).get();
      await Promise.all(old.docs.map(d => d.ref.delete()));
    } catch { }
    return true;
  } catch (e) {
    console.warn('Firestore claim totp_used failed:', e.message);
    return false; // sem garantia de uso único, não autentica
  }
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function fsRevokeToken(token, expMs) {
  if (!hasFirestore()) return false;
  try {
    await db.collection('revoked_tokens').doc(hashToken(token)).set({ exp: expMs });
    // Limpeza best-effort de tokens revogados já expirados
    try {
      const old = await db.collection('revoked_tokens').where('exp', '<', Date.now()).get();
      await Promise.all(old.docs.map(d => d.ref.delete()));
    } catch { }
    return true;
  } catch (e) {
    console.warn('Firestore revoke token failed:', e.message);
    return false;
  }
}

async function fsIsTokenRevoked(token) {
  if (!hasFirestore()) return false;
  try {
    const snap = await db.collection('revoked_tokens').doc(hashToken(token)).get();
    return snap.exists;
  } catch (e) {
    console.warn('Firestore check revoked token failed:', e.message);
    return false;
  }
}

function cleanupLocalMap(map, maxAgeMs) {
  const now = Date.now();
  for (const [key, val] of map.entries()) {
    if (typeof val === 'number' && now - val > maxAgeMs) {
      map.delete(key);
    }
  }
}

class AuthManager {
  constructor(config = {}) {
    this.secret = config.secret || process.env.SESSION_SECRET || 'dev-secret';
    this.jwtExpires = config.jwtExpires || process.env.JWT_EXPIRES || '12h';
    this.loginMaxAttempts = config.loginMaxAttempts || parseInt(process.env.LOGIN_MAX_ATTEMPTS || '5', 10);
    this.loginBlockMinutes = config.loginBlockMinutes || parseInt(process.env.LOGIN_BLOCK_MINUTES || '15', 10);
    // Fallback em memria quando no h Firestore
    this.loginAttempts = new Map();
    this.usedTotpTokens = new Map();
    this.revokedTokens = new Map();
  }

  getClientIp(req) {
    const fwd = req.headers['x-forwarded-for'];
    if (fwd) return String(fwd).split(',')[0].trim();
    return req.socket.remoteAddress || 'unknown';
  }

  // Reserva a tentativa atomicamente (transacao): rajadas paralelas nao furam o limite.
  async fsRegisterAttempt(ip) {
    const ref = db.collection('rate_limits').doc(ip);
    const blockMs = this.loginBlockMinutes * 60 * 1000;
    return db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      const now = Date.now();
      let data = snap.exists ? snap.data() : { count: 0, blockedUntil: 0 };
      if (data.blockedUntil && now >= data.blockedUntil) data = { count: 0, blockedUntil: 0 };
      if ((data.blockedUntil && now < data.blockedUntil) || data.count >= this.loginMaxAttempts) {
        if (!data.blockedUntil || now >= data.blockedUntil) data.blockedUntil = now + blockMs;
        tx.set(ref, data);
        return { blocked: true, count: data.count || 0, remaining: 0 };
      }
      data.count = (data.count || 0) + 1;
      if (data.count >= this.loginMaxAttempts) data.blockedUntil = now + blockMs;
      tx.set(ref, data);
      return { blocked: false, count: data.count, remaining: Math.max(0, this.loginMaxAttempts - data.count) };
    });
  }

  registerMemoryAttempt(ip) {
    const now = Date.now();
    let entry = this.loginAttempts.get(ip);
    if (entry && entry.blockedUntil && now >= entry.blockedUntil) entry = null;
    if (!entry) entry = { count: 0, blockedUntil: 0 };
    if (entry.blockedUntil && now < entry.blockedUntil) {
      return { blocked: true, count: entry.count, remaining: 0 };
    }
    entry.count++;
    if (entry.count >= this.loginMaxAttempts) entry.blockedUntil = now + this.loginBlockMinutes * 60 * 1000;
    this.loginAttempts.set(ip, entry);
    return { blocked: false, count: entry.count, remaining: Math.max(0, this.loginMaxAttempts - entry.count) };
  }

  async registerAttempt(ip) {
    if (hasFirestore()) {
      try {
        return await this.fsRegisterAttempt(ip);
      } catch (e) {
        console.warn('Firestore registerAttempt failed, usando memoria:', e.message);
      }
    }
    return this.registerMemoryAttempt(ip);
  }

  async resetAttempts(ip) {
    this.loginAttempts.delete(ip);
    if (hasFirestore()) await fsDelRateLimit(ip);
  }

  // Retorna true so para quem conseguiu marcar o codigo como usado (uso unico real).
  async claimTotpUsed(code) {
    if (hasFirestore()) return fsClaimTotp(code, 60000);
    cleanupLocalMap(this.usedTotpTokens, 60000);
    if (this.usedTotpTokens.has(code)) return false;
    this.usedTotpTokens.set(code, Date.now());
    return true;
  }

  parseCookies(req) {
    const header = req.headers.cookie || '';
    const out = {};
    header.split(';').forEach(p => {
      const i = p.indexOf('=');
      if (i > -1) {
        const key = p.slice(0, i).trim();
        const raw = p.slice(i + 1).trim();
        try {
          out[key] = decodeURIComponent(raw);
        } catch {
          out[key] = raw;
        }
      }
    });
    return out;
  }

  async verifyToken(req) {
    const cookies = this.parseCookies(req);
    const token = cookies.token;
    if (!token) return null;
    try {
      const payload = jwt.verify(token, this.secret);
      if (hasFirestore()) {
        if (await fsIsTokenRevoked(token)) return null;
      } else {
        const hash = hashToken(token);
        const exp = this.revokedTokens.get(hash);
        if (exp) {
          if (Date.now() < exp) return null;
          this.revokedTokens.delete(hash);
        }
      }
      return payload;
    } catch {
      return null;
    }
  }

  async revokeToken(req) {
    const cookies = this.parseCookies(req);
    const token = cookies.token;
    if (!token) return;
    let expMs = Date.now() + 12 * 60 * 60 * 1000;
    try {
      const payload = jwt.verify(token, this.secret);
      if (payload.exp) expMs = payload.exp * 1000;
    } catch {
      return;
    }
    if (hasFirestore()) {
      await fsRevokeToken(token, expMs);
      return;
    }
    this.revokedTokens.set(hashToken(token), expMs);
  }

  createToken(payload) {
    // Só estes campos entram no token; nunca copia o objeto recebido inteiro.
    const claims = { user: payload.user, role: payload.role };
    if (payload.method) claims.method = payload.method;
    return jwt.sign(claims, this.secret, { expiresIn: this.jwtExpires });
  }

  isSecure(req) {
    if (process.env.VERCEL) return true;
    return Boolean(req && req.headers && req.headers['x-forwarded-proto'] === 'https');
  }

  setAuthCookie(res, token, req) {
    const secure = this.isSecure(req) ? '; Secure' : '';
    res.setHeader('Set-Cookie', `token=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${12 * 60 * 60}${secure}`);
  }

  clearAuthCookie(res, req) {
    const secure = this.isSecure(req) ? '; Secure' : '';
    res.setHeader('Set-Cookie', `token=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`);
  }

  totpConfigured() {
    return Boolean(process.env.ADMIN_TOTP_SECRET);
  }

// nosemgrep: javascript.jsonwebtoken.security.audit.jwt-exposed-data.jwt-exposed-data -
// Payload contém apenas { user, role }, sem dados sensíveis nem senhas. Cookie HttpOnly.
  async verifyTotpCode(code) {
    const secret = process.env.ADMIN_TOTP_SECRET;
    const cleanCode = String(code || '').trim();
    if (!secret || !/^\d{6}$/.test(cleanCode)) return false;

    let valid = false;
    try {
      const { verifySync } = await loadOtplib();
      valid = verifySync({ secret, token: cleanCode, epochTolerance: [30, 30] }).valid;
    } catch { }
    if (!valid) return false;
    return this.claimTotpUsed(cleanCode);
  }
}

module.exports = AuthManager;