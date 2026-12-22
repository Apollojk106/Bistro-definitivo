const jwt = require('jsonwebtoken');

// otplib v13 é ESM puro; import() dinâmico evita ERR_REQUIRE_ESM no runtime da Vercel.
let otplibPromise = null;
function loadOtplib() {
  if (!otplibPromise) otplibPromise = import('otplib');
  return otplibPromise;
}

class AuthManager {
  constructor(config = {}) {
    this.secret = config.secret || process.env.SESSION_SECRET || 'dev-secret';
    this.jwtExpires = config.jwtExpires || process.env.JWT_EXPIRES || '12h';
    this.loginMaxAttempts = config.loginMaxAttempts || parseInt(process.env.LOGIN_MAX_ATTEMPTS || '5', 10);
    this.loginBlockMinutes = config.loginBlockMinutes || parseInt(process.env.LOGIN_BLOCK_MINUTES || '15', 10);
    this.loginAttempts = new Map();
    // Bloqueia reuso do mesmo código TOTP por 60s (janela aceita ±30s, um passo de cada lado)
    this.usedTotpTokens = new Map();
  }

  getClientIp(req) {
    const fwd = req.headers['x-forwarded-for'];
    if (fwd) return String(fwd).split(',')[0].trim();
    return req.socket.remoteAddress || 'unknown';
  }

  isBlocked(ip) {
    const entry = this.loginAttempts.get(ip);
    if (!entry) return false;
    if (entry.blockedUntil && Date.now() < entry.blockedUntil) return true;
    if (entry.blockedUntil && Date.now() >= entry.blockedUntil) {
      this.loginAttempts.delete(ip);
      return false;
    }
    return false;
  }

  registerFail(ip) {
    const entry = this.loginAttempts.get(ip) || { count: 0, blockedUntil: 0 };
    entry.count++;
    if (entry.count >= this.loginMaxAttempts) {
      entry.blockedUntil = Date.now() + this.loginBlockMinutes * 60 * 1000;
    }
    this.loginAttempts.set(ip, entry);
  }

  resetAttempts(ip) {
    this.loginAttempts.delete(ip);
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

  verifyToken(req) {
    const cookies = this.parseCookies(req);
    const token = cookies.token;
    if (!token) return null;
    try {
      return jwt.verify(token, this.secret);
    } catch {
      return null;
    }
  }

  createToken(payload) {
    return jwt.sign(payload, this.secret, { expiresIn: this.jwtExpires });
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

  async verifyTotpCode(code) {
    const secret = process.env.ADMIN_TOTP_SECRET;
    const cleanCode = String(code || '').trim();
    if (!secret || !/^\d{6}$/.test(cleanCode)) return false;

    const now = Date.now();
    for (const [used, ts] of this.usedTotpTokens.entries()) {
      if (now - ts > 60000) this.usedTotpTokens.delete(used);
    }
    if (this.usedTotpTokens.has(cleanCode)) return false;

    try {
      const { verifySync } = await loadOtplib();
      const result = verifySync({ secret, token: cleanCode, epochTolerance: [30, 30] });
      if (result.valid) {
        this.usedTotpTokens.set(cleanCode, now);
        return true;
      }
    } catch { }
    return false;
  }
}

module.exports = AuthManager;