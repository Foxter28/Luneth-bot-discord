/**
 * Admin settings HTTP routes & cookie-session auth (/admin & /api/admin/*).
 *
 * Completely separate from the Lunera profile page (/) and /guide.
 * Access requires `process.env.ADMIN_PASSWORD` to be configured and verified.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const settingsStore = require('./settingsStore');

const ADMIN_HTML_PATH = path.join(__dirname, '..', 'public', 'admin.html');
const COOKIE_NAME = 'luneth_admin';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 512 * 1024; // 512 KB for bulk locale edits

const SESSION_SECRET =
  process.env.ADMIN_SESSION_SECRET ||
  process.env.DISCORD_TOKEN ||
  crypto.randomBytes(32).toString('hex');

// Simple in-memory login throttle per IP (5 failed attempts -> 5 min lockout).
const failedAttempts = new Map();
const MAX_FAILS = 5;
const LOCKOUT_MS = 5 * 60 * 1000;

function getAdminPassword() {
  return String(process.env.ADMIN_PASSWORD || '').trim();
}

function sha256(str) {
  return crypto.createHash('sha256').update(String(str)).digest();
}

function safeCompareSecret(a, b) {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function signAdminCookie() {
  const payload = Buffer.from(JSON.stringify({ role: 'admin', exp: Date.now() + SESSION_TTL_MS })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(`admin:${payload}`).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAdminCookie(token) {
  if (!token || !token.includes('.')) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(`admin:${payload}`).digest('base64url');
  if (sig.length !== expected.length) return false;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return data.role === 'admin' && Date.now() < Number(data.exp || 0);
  } catch {
    return false;
  }
}

function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function isAuthenticated(req) {
  if (!getAdminPassword()) return false;
  const cookies = parseCookies(req);
  return verifyAdminCookie(cookies[COOKIE_NAME]);
}

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let aborted = false;
    req.on('data', (chunk) => {
      if (aborted) return;
      raw += chunk;
      if (raw.length > MAX_BODY_BYTES) {
        aborted = true;
        reject(new Error('Payload terlalu besar.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (aborted) return;
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Format JSON tidak valid.'));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function getClientIp(req) {
  const fwd = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket?.remoteAddress || 'unknown';
}

function cookieFlags(req) {
  const isHttps = String(req.headers?.['x-forwarded-proto'] || '').toLowerCase() === 'https';
  return `HttpOnly; SameSite=Strict; Path=/${isHttps ? '; Secure' : ''}`;
}

async function handleAdminRequest(req, res, pathname) {
  // 1. Standalone HTML page (/admin or /admin/)
  if (pathname === '/admin' || pathname === '/admin/') {
    fs.readFile(ADMIN_HTML_PATH, (err, content) => {
      if (err) {
        res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(err.code === 'ENOENT' ? 'Admin page not found' : 'Failed to load admin page');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(content);
    });
    return true;
  }

  if (!pathname.startsWith('/api/admin/')) return false;

  // 2. Session status check
  if (pathname === '/api/admin/session' && req.method === 'GET') {
    return sendJson(res, 200, {
      configured: Boolean(getAdminPassword()),
      authenticated: isAuthenticated(req),
    }), true;
  }

  // 3. Login
  if (pathname === '/api/admin/login' && req.method === 'POST') {
    const expected = getAdminPassword();
    if (!expected) {
      return sendJson(res, 503, {
        error: 'ADMIN_PASSWORD belum diatur di environment server (.env atau Fly.io Secrets).',
      }), true;
    }

    const ip = getClientIp(req);
    const rec = failedAttempts.get(ip);
    if (rec && rec.lockedUntil > Date.now()) {
      const waitSec = Math.ceil((rec.lockedUntil - Date.now()) / 1000);
      return sendJson(res, 429, { error: `Terlalu banyak percobaan salah. Coba lagi dalam ${waitSec} detik.` }), true;
    }

    try {
      const body = await readJsonBody(req);
      const pw = String(body?.password || '');
      if (!pw || !safeCompareSecret(pw, expected)) {
        const nextCount = (rec && rec.lockedUntil <= Date.now() ? 0 : rec?.count || 0) + 1;
        failedAttempts.set(ip, {
          count: nextCount,
          lockedUntil: nextCount >= MAX_FAILS ? Date.now() + LOCKOUT_MS : 0,
        });
        return sendJson(res, 401, { error: 'Password admin salah.' }), true;
      }

      failedAttempts.delete(ip);
      const token = signAdminCookie();
      const maxAge = Math.floor(SESSION_TTL_MS / 1000);
      return sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': `${COOKIE_NAME}=${encodeURIComponent(token)}; Max-Age=${maxAge}; ${cookieFlags(req)}` }
      ), true;
    } catch (err) {
      return sendJson(res, 400, { error: err.message }), true;
    }
  }

  // 4. Logout
  if (pathname === '/api/admin/logout' && req.method === 'POST') {
    return sendJson(
      res,
      200,
      { ok: true },
      { 'Set-Cookie': `${COOKIE_NAME}=; Max-Age=0; ${cookieFlags(req)}` }
    ), true;
  }

  // All data endpoints require an authenticated admin session.
  if (!isAuthenticated(req)) {
    return sendJson(res, 401, { error: 'Unauthorized. Silakan login dulu.' }), true;
  }

  // 5. Read full snapshot (config, locales, command metadata)
  if (pathname === '/api/admin/settings' && req.method === 'GET') {
    try {
      const snapshot = await settingsStore.getAdminSnapshot();
      return sendJson(res, 200, snapshot), true;
    } catch (err) {
      return sendJson(res, 500, { error: err.message || 'Gagal memuat pengaturan.' }), true;
    }
  }

  // 6. Save config overrides
  if (pathname === '/api/admin/config' && req.method === 'PUT') {
    try {
      const body = await readJsonBody(req);
      const resData = await settingsStore.saveConfigOverrides(body?.config || body);
      return sendJson(res, 200, { ok: true, ...resData }), true;
    } catch (err) {
      return sendJson(res, 400, { error: err.message }), true;
    }
  }

  // 7. Reset config to defaults
  if (pathname === '/api/admin/config/reset' && req.method === 'POST') {
    try {
      const resData = await settingsStore.resetConfigOverrides();
      return sendJson(res, 200, { ok: true, ...resData }), true;
    } catch (err) {
      return sendJson(res, 500, { error: err.message }), true;
    }
  }

  // 8. Save locale overrides (single lang or both id+en together)
  if (pathname === '/api/admin/locales' && req.method === 'PUT') {
    try {
      const body = await readJsonBody(req);
      const out = {};
      if (body?.both && typeof body.both === 'object') {
        if (body.both.id) out.id = await settingsStore.saveLocaleOverrides('id', body.both.id);
        if (body.both.en) out.en = await settingsStore.saveLocaleOverrides('en', body.both.en);
      } else {
        const lang = body?.lang;
        out[lang] = await settingsStore.saveLocaleOverrides(lang, body?.updates || {});
      }
      return sendJson(res, 200, { ok: true, localeOverrides: out }), true;
    } catch (err) {
      return sendJson(res, 400, { error: err.message }), true;
    }
  }

  // 9. Reset locale overrides to defaults
  if (pathname === '/api/admin/locales/reset' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const lang = body?.lang || 'all';
      const localeOverrides = await settingsStore.resetLocaleOverrides(lang);
      return sendJson(res, 200, { ok: true, localeOverrides }), true;
    } catch (err) {
      return sendJson(res, 400, { error: err.message }), true;
    }
  }

  // 10. Read Luneth AI settings, Gemini key status & cached server channels
  if (pathname === '/api/admin/ai' && req.method === 'GET') {
    try {
      const aiService = require('./aiService');
      const { getGuildChannels } = require('./guildInfo');
      await aiService.loadAiSettings();
      return sendJson(res, 200, {
        ai: aiService.getAiSettings(),
        geminiKeyPresent: Boolean(String(process.env.GEMINI_API_KEY || '').trim()),
        lastError: aiService.getLastAiError(),
        channels: getGuildChannels(),
      }), true;
    } catch (err) {
      return sendJson(res, 500, { error: err.message }), true;
    }
  }

  // 11. Save Luneth AI settings & knowledge base
  if (pathname === '/api/admin/ai' && req.method === 'PUT') {
    try {
      const body = await readJsonBody(req);
      const aiService = require('./aiService');
      const saved = await aiService.saveAiSettings(body?.ai || body);
      return sendJson(res, 200, { ok: true, ai: saved }), true;
    } catch (err) {
      return sendJson(res, 400, { error: err.message }), true;
    }
  }

  // 12. Test Gemini API connection live and return real error details if any
  if (pathname === '/api/admin/ai/test' && req.method === 'POST') {
    try {
      const aiService = require('./aiService');
      const result = await aiService.testGeminiConnection();
      return sendJson(res, 200, result), true;
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message }), true;
    }
  }

  return sendJson(res, 404, { error: 'Admin endpoint not found' }), true;
}

module.exports = {
  handleAdminRequest,
  isAuthenticated,
  signAdminCookie,
  verifyAdminCookie,
};
