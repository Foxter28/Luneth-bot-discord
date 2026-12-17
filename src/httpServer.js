// Minimal HTTP server for Render + the Lunera landing page.
//
// Render Web Services must bind to an HTTP port (process.env.PORT) to be
// considered "live" — otherwise it keeps reporting "No open ports detected".
//
// This server:
//   1. Serves the static landing page from public/ (index.html, favicon, etc.)
//   2. Proxies the Discord widget JSON via /api/widget so the browser never
//      needs to hit Discord directly (avoids CORS/rate-limit issues, lets us
//      cache server-side, and never exposes any secret).
//   3. Provides a /health check for uptime monitors.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const discordService = require('./discordService');
const { fetchWidget, fetchRoster, resolveMember } = discordService;
const { addComment, getAll: getComments } = require('./commentStore');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SDK_DIR = path.resolve(__dirname, '..', 'node_modules', '@discord', 'embedded-app-sdk', 'output');

// Short-lived cache for Discord access tokens + HMAC secret for session tokens
const tokenUserCache = new Map(); // accessToken -> { id, username, expiresAt }
const SESSION_SECRET = process.env.ACTIVITY_SESSION_SECRET || process.env.CLIENT_SECRET || process.env.DISCORD_TOKEN || crypto.randomBytes(32).toString('hex');

function signSession(user) {
  const payload = Buffer.from(JSON.stringify({ id: user.id, username: user.username, exp: Date.now() + 6 * 3600 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySession(token) {
  if (!token || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.id || Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

async function resolveActivityUser(authHeader) {
  const token = String(authHeader || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;

  // 1. Check our signed session token
  const sess = verifySession(token);
  if (sess) return { id: sess.id, username: sess.username };

  // 2. Check cached Discord token
  const cached = tokenUserCache.get(token);
  if (cached && cached.expiresAt > Date.now()) {
    return { id: cached.id, username: cached.username };
  }

  // 3. Fallback: verify with Discord API once and cache
  const me = await (await fetch('https://discord.com/api/v10/users/@me', {
    headers: { Authorization: `Bearer ${token}` },
  })).json();
  if (!me?.id) return null;
  tokenUserCache.set(token, { id: me.id, username: me.username, expiresAt: Date.now() + 30 * 60 * 1000 });
  return { id: me.id, username: me.username };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav'
};

function serveFile(res, filePath) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      if (err.code === 'ENOENT') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Oops — something went wrong.');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    });
    res.end(content);
  });
}

function serveIndex(res) {
  const indexPath = path.join(PUBLIC_DIR, 'index.html');
  serveFile(res, indexPath);
}

async function serveWidget(res) {
  try {
    const data = await fetchWidget();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
  } catch (err) {
    // Should never happen (fetchWidget always resolves), but guard anyway.
    console.warn('[http] widget handler error:', err.message);
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ available: false, source: 'fallback' }));
  }
}

async function serveRoster(res) {
  try {
    const data = await fetchRoster();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify(data));
  } catch (err) {
    // Guard anyway — never let a Discord hiccup break the page.
    console.warn('[http] roster handler error:', err.message);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify({ roles: [] }));
  }
}

const server = http.createServer(async (req, res) => {
  // Parse URL path, stripping query string.
  let url;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }
  let pathname = url.pathname;

  // Normalize paths forwarded through Discord Activity URL mapping proxy
  // (when "/" maps to ".../activity", subpaths arrive as "/activity/api/..." or "/activityapi/...").
  if (pathname.startsWith('/activity/api/')) {
    pathname = pathname.slice('/activity'.length);
  } else if (pathname.startsWith('/activityapi/')) {
    pathname = '/' + pathname.slice('/activity'.length);
  }

  // --- Standalone Admin Settings page & API (/admin, /api/admin/*) ---
  if (pathname === '/admin' || pathname === '/admin/' || pathname === '/admin.html' || pathname.startsWith('/api/admin/')) {
    const { handleAdminRequest } = require('./adminHttp');
    const handled = await handleAdminRequest(req, res, pathname === '/admin.html' ? '/admin' : pathname);
    if (handled) return;
  }

  // --- Activity: SDK ES module bundle (same-origin, zero external CDN) ---
  if (pathname.startsWith('/activity/sdk/') || pathname.startsWith('/sdk/')) {
    const rel = pathname.startsWith('/activity/sdk/')
      ? pathname.slice('/activity/sdk/'.length)
      : pathname.slice('/sdk/'.length);
    const decodedRel = decodeURIComponent(rel).replace(/^\/+/, '');
    const fullSdkPath = path.resolve(SDK_DIR, decodedRel);
    if (!fullSdkPath.startsWith(SDK_DIR + path.sep) && fullSdkPath !== SDK_DIR) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    return serveFile(res, fullSdkPath);
  }

  // --- Activity: OAuth2 token exchange ---
  if (pathname === '/api/activity/token' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 4096) req.destroy(); });
    req.on('end', async () => {
      try {
        const { code } = JSON.parse(body || '{}');
        if (!code) { res.writeHead(400, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'missing code'})); return; }
        const clientId = process.env.ACTIVITY_APP_ID || process.env.CLIENT_ID || '1347890424919887892';
        const clientSecret = process.env.ACTIVITY_CLIENT_SECRET || process.env.CLIENT_SECRET || '';
        if (!clientSecret) {
          res.writeHead(500, {'Content-Type':'application/json'});
          res.end(JSON.stringify({ error: 'CLIENT_SECRET belum dikonfigurasi di server (Render Environment).' }));
          return;
        }
        const params = new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'authorization_code',
          code,
        });
        const r = await fetch('https://discord.com/api/v10/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: params.toString(),
        });
        const j = await r.json();
        if (!r.ok || !j.access_token) {
          res.writeHead(400, {'Content-Type':'application/json'});
          res.end(JSON.stringify({ error: j.error_description || j.error || 'OAuth token exchange failed', detail: j }));
          return;
        }

        // Resolve user once and issue signed session token + initial balance/lang
        const me = await (await fetch('https://discord.com/api/v10/users/@me', {
          headers: { Authorization: `Bearer ${j.access_token}` },
        })).json();
        if (!me?.id) {
          res.writeHead(401, {'Content-Type':'application/json'});
          res.end(JSON.stringify({ error: 'Failed to resolve Discord user' }));
          return;
        }
        tokenUserCache.set(j.access_token, { id: me.id, username: me.username, expiresAt: Date.now() + 30 * 60 * 1000 });
        const db = require('./database');
        const { normalizeLang } = require('./i18n');
        const user = await db.getUser(me.id);
        const rawLang = await db.getUserLang(me.id).catch(() => 'en');
        const sessionToken = signSession({ id: me.id, username: me.username });

        res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
        res.end(JSON.stringify({
          access_token: j.access_token,
          session_token: sessionToken,
          user: { id: me.id, username: me.global_name || me.username, balance: user.balance, lang: normalizeLang(rawLang) || 'en' },
        }));
      } catch (e) {
        console.error('[activity/token]', e.message);
        res.writeHead(500, {'Content-Type':'application/json'});
        res.end(JSON.stringify({error:'server error'}));
      }
    });
    return;
  }

  // --- Activity: get balance & language for authenticated user ---
  if (pathname === '/api/activity/me' && req.method === 'GET') {
    try {
      const resolved = await resolveActivityUser(req.headers['authorization']);
      if (!resolved) { res.writeHead(401, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'unauthorized'})); return; }
      const db = require('./database');
      const { normalizeLang } = require('./i18n');
      const user = await db.getUser(resolved.id);
      const rawLang = await db.getUserLang(resolved.id).catch(() => 'en');
      res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'no-cache'});
      res.end(JSON.stringify({ id: resolved.id, username: resolved.username, balance: user.balance, lang: normalizeLang(rawLang) || 'en' }));
    } catch (e) {
      console.error('[activity/me]', e.message);
      res.writeHead(500, {'Content-Type':'application/json'});
      res.end(JSON.stringify({error:'server error'}));
    }
    return;
  }

  // --- Activity: lobby snapshot (profile, quest, standings, stands-in for the chronicle log) ---
  if (pathname === '/api/activity/lobby' && req.method === 'GET') {
    try {
      const resolved = await resolveActivityUser(req.headers['authorization']);
      if (!resolved) { res.writeHead(401, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'unauthorized'})); return; }
      const db = require('./database');
      const shopItems = require('./shopItems');
      const uid = resolved.id;
      const [user, stamina, quest, inv, wstats, coins, levels, guild] = await Promise.all([
        db.getUser(uid),
        db.getStamina(uid),
        db.getQuest(uid),
        db.getInventory(uid),
        db.getWordleStats(uid),
        db.getLeaderboard(5),
        db.getLevelLeaderboard(5),
        db.getStreakUser(uid).catch(() => null),
      ]);
      const ids = [...new Set([...coins, ...levels].map(r => String(r.userId)))];
      const names = new Map(await Promise.all(ids.map(async (id) => {
        const u = await discordService.fetchDiscordUser(id);
        return [id, u?.username || id];
      })));
      const nameOf = id => (id === uid ? resolved.username : names.get(String(id)) || id);
      res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'no-cache'});
      res.end(JSON.stringify({
        profile: {
          level: user.level || 1,
          xp: user.xp || 0,
          xpNeeded: db.getXpForLevel(user.level || 1),
          coins: user.balance,
          stamina,
          staminaMax: db.STAMINA_MAX,
          streak: guild?.current_streak || 0,
        },
        quest: { type: quest.type, progress: quest.progress, goal: quest.goal, reward: quest.reward, claimed: quest.claimed },
        wordle: { streak: wstats.current_streak || 0, best: wstats.best_streak || 0, games: wstats.games || 0 },
        // ponytail: no transactions table exists, so "chronicle" = current stands. Add a ledger table when real history is wanted.
        chronicle: [
          { key: 'wordle', label: 'LuWordle', value: `${wstats.current_streak || 0}× · ${wstats.wins || 0}W` },
          { key: 'streak', label: 'Chat streak', value: `${guild?.current_streak || 0}d` },
          { key: 'level', label: 'Level', value: `${user.level || 1} · ${user.xp || 0} XP` },
          { key: 'stamina', label: 'Stamina', value: `${stamina}/${db.STAMINA_MAX}` },
        ],
        inventory: inv.map(r => {
          const item = shopItems.find(i => i.id === r.itemId);
          return { id: r.itemId, name: item?.name || r.itemId, qty: r.quantity, category: item?.category || 'material' };
        }),
        rankings: {
          coins: coins.map((r, i) => ({ rank: i + 1, id: String(r.userId), name: nameOf(r.userId), score: r.balance })),
          levels: levels.map((r, i) => ({ rank: i + 1, id: String(r.userId), name: nameOf(r.userId), score: r.level, xp: r.xp })),
        },
      }));
    } catch (e) {
      console.error('[activity/lobby]', e.message);
      res.writeHead(500, {'Content-Type':'application/json'});
      res.end(JSON.stringify({error:'server error'}));
    }
    return;
  }

  // --- Activity: play slots (server-authoritative spin synced with bot DB) ---
  if (pathname === '/api/activity/slots' && req.method === 'POST') {
    const authHeader = req.headers['authorization'] || '';
    let body = '';
    req.on('data', c => { body += c; if (body.length > 4096) req.destroy(); });
    req.on('end', async () => {
      try {
        const resolved = await resolveActivityUser(authHeader);
        if (!resolved) { res.writeHead(401, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'unauthorized'})); return; }

        const { bet } = JSON.parse(body || '{}');
        const betN = parseInt(bet, 10);
        const { SYMBOL_TABLE, MAX_BET } = require('./commands/slots');
        if (!betN || betN <= 0 || betN > MAX_BET) {
          res.writeHead(400, {'Content-Type':'application/json'});
          res.end(JSON.stringify({error:`invalid bet (1-${MAX_BET})`}));
          return;
        }

        const db = require('./database');
        const user = await db.getUser(resolved.id);
        if (user.balance < betN) {
          res.writeHead(400, {'Content-Type':'application/json'});
          res.end(JSON.stringify({error:'insufficient balance', balance: user.balance}));
          return;
        }

        // Reuse symbol weights & multipliers from slots.js; map to clean icon keys (no Windows emoji)
        const EMOJI_TO_KEY = { '🍒': 'cherry', '🍋': 'lemon', '🍇': 'grape', '⭐': 'star', '🌙': 'moon', '💎': 'diamond' };
        const totalWeight = SYMBOL_TABLE.reduce((s, x) => s + x.weight, 0);
        const multByKey = Object.fromEntries(SYMBOL_TABLE.map(s => [EMOJI_TO_KEY[s.emoji], s.multiplier]));
        function rndKey() {
          let r = Math.random() * totalWeight;
          for (const s of SYMBOL_TABLE) { r -= s.weight; if (r <= 0) return EMOJI_TO_KEY[s.emoji]; }
          return EMOJI_TO_KEY[SYMBOL_TABLE[SYMBOL_TABLE.length - 1].emoji];
        }
        const grid = Array.from({ length: 3 }, () => [rndKey(), rndKey(), rndKey()]);
        const paylines = [
          { key: 'row0', cells: [grid[0][0], grid[0][1], grid[0][2]] },
          { key: 'row1', cells: [grid[1][0], grid[1][1], grid[1][2]] },
          { key: 'row2', cells: [grid[2][0], grid[2][1], grid[2][2]] },
          { key: 'diag1', cells: [grid[0][0], grid[1][1], grid[2][2]] },
          { key: 'diag2', cells: [grid[2][0], grid[1][1], grid[0][2]] },
        ];
        const wins = paylines.filter(p => p.cells[0] === p.cells[1] && p.cells[1] === p.cells[2]);
        const totalMult = wins.reduce((s, p) => s + multByKey[p.cells[0]], 0);
        const payout = Math.floor(betN * totalMult);
        const net = payout - betN;
        await db.updateBalance(resolved.id, net);
        const updated = await db.getUser(resolved.id);

        res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
        res.end(JSON.stringify({ grid, wins: wins.map(w => w.key), totalMult, payout, net, balance: updated.balance }));
      } catch (e) {
        console.error('[activity/slots]', e.message);
        res.writeHead(500, {'Content-Type':'application/json'});
        res.end(JSON.stringify({error:'server error'}));
      }
    });
    return;
  }

  // --- Discord widget proxy (server-side, no secret exposed) ---
  if (pathname === '/api/widget') {
    return serveWidget(res);
  }

  // --- Luminary Roster (server-side Discord user lookup for staff) ---
  if (pathname === '/api/luminary-roster') {
    return serveRoster(res);
  }

  // --- Health check ---
  if (pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('OK');
    return;
  }

  // --- Boosters API — live data from bot via boosterStore ---
  if (pathname === '/api/boosters') {
    try {
      const { getBoosters } = require('./boosterStore');
      const data = getBoosters();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify(data));
    } catch {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify({ boosters: [], count: 0, updatedAt: 0 }));
    }
    return;
  }

  // --- Guild stats (member count from bot) ---
  if (pathname === '/api/stats') {
    try {
      const { getMemberCount } = require('./guildInfo');
      const mc = getMemberCount();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify({ memberCount: mc }));
    } catch {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify({ memberCount: null }));
    }
    return;
  }

  if (pathname === '/api/comments' && req.method === 'DELETE') {
    try {
      const commentStore = require('./commentStore');
      commentStore.clearAll();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true }));
    } catch {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Failed' }));
    }
    return;
  }
  // --- Guestbook comments ---
  if (pathname === '/api/comments' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify(getComments()));
    return;
  }
  if (pathname === '/api/comments' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 8192) req.destroy(); });
    req.on('end', async () => {
      try {
        const { name, message } = JSON.parse(body || '{}');
        const msg = String(message || '').trim().slice(0, 1000);
        if (!msg) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Empty message' })); return; }
        const nick = String(name || '').trim().slice(0, 50);
        let displayName = 'Anonymous Person';
        if (nick) {
          const { resolveMember } = require('./discordService');
          const member = await resolveMember(nick);
          if (member) displayName = member.displayName;
        }
        const saved = addComment({ name: nick || null, displayName, message: msg });
        res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(saved));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Invalid request' }));
      }
    });
    return;
  }

  // --- Root route ---
  if (pathname === '/' || pathname === '/index.html') {
    return serveIndex(res);
  }

  // --- Discord Activity entry ---
  if (pathname === '/activity' || pathname.startsWith('/activity/')) {
    const sub = pathname === '/activity' || pathname === '/activity/' ? 'index.html' : decodeURIComponent(pathname.slice('/activity/'.length)).replace(/^\/+/, '');
    const activityRoot = path.join(PUBLIC_DIR, 'activity');
    const activityPath = path.resolve(activityRoot, sub || 'index.html');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if ((activityPath.startsWith(activityRoot + path.sep) || activityPath === path.join(activityRoot, 'index.html')) && fs.existsSync(activityPath) && fs.statSync(activityPath).isFile()) {
      return serveFile(res, activityPath);
    }
    const indexPath = path.join(activityRoot, 'index.html');
    if (fs.existsSync(indexPath)) return serveFile(res, indexPath);
  }

  // --- Bot Guide page route ---
  if (pathname === '/guide' || pathname === '/guide.html' || pathname === '/luneth') {
    const guidePath = path.join(PUBLIC_DIR, 'guide.html');
    if (fs.existsSync(guidePath)) {
      return serveFile(res, guidePath);
    }
  }

  // --- Static files from public/ (with path-traversal guard) ---
  const decoded = decodeURIComponent(pathname);
  // Strip leading slashes so the path is treated as relative to PUBLIC_DIR.
  const relativePath = decoded.replace(/^\/+/, '');
  const fullStaticPath = path.resolve(PUBLIC_DIR, relativePath);
  // Robust containment check: the resolved path must live inside PUBLIC_DIR.
  if (!fullStaticPath.startsWith(PUBLIC_DIR + path.sep) && fullStaticPath !== PUBLIC_DIR) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  // Only serve known static file types (don't leak arbitrary files).
  const ext = path.extname(fullStaticPath).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(MIME, ext)) {
    // Directories or unknown extensions: try index.html, else 404.
    if (relativePath.endsWith('/') || relativePath === '') {
      return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  return serveFile(res, fullStaticPath);
});

async function startHttpServer() {
  try {
    const { loadOverrides } = require('./settingsStore');
    await loadOverrides();
  } catch (err) {
    console.warn('⚠️ Failed to load runtime settings overrides at startup:', err.message);
  }
  return new Promise((resolve) => {
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`🌐 Lunera page running at http://0.0.0.0:${PORT}`);
      resolve();
    });
  });
}

module.exports = { startHttpServer };
