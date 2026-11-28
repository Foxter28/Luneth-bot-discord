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
const { URL } = require('url');
const { fetchWidget, fetchRoster, resolveMember } = require('./discordService');
const { addComment, getAll: getComments } = require('./commentStore');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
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
  const pathname = url.pathname;

  // --- Activity: OAuth2 token exchange ---
  // Discord SDK sends the code here; we exchange for access_token and cache it.
  if (pathname === '/api/activity/token' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 4096) req.destroy(); });
    req.on('end', async () => {
      try {
        const { code } = JSON.parse(body || '{}');
        if (!code) { res.writeHead(400, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'missing code'})); return; }
        const params = new URLSearchParams({
          client_id: process.env.CLIENT_ID || '1347890424919887892',
          client_secret: process.env.CLIENT_SECRET || '',
          grant_type: 'authorization_code',
          code,
        });
        const r = await fetch('https://discord.com/api/v10/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: params.toString(),
        });
        const j = await r.json();
        if (!r.ok) { res.writeHead(400, {'Content-Type':'application/json'}); res.end(JSON.stringify(j)); return; }
        res.writeHead(200, {'Content-Type':'application/json'});
        res.end(JSON.stringify({ access_token: j.access_token }));
      } catch {
        res.writeHead(500, {'Content-Type':'application/json'});
        res.end(JSON.stringify({error:'server error'}));
      }
    });
    return;
  }

  // --- Activity: get balance for authenticated user ---
  if (pathname === '/api/activity/me' && req.method === 'GET') {
    const authHeader = req.headers['authorization'] || '';
    const token = authHeader.replace(/^Bearer\s+/i, '');
    if (!token) { res.writeHead(401, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'no token'})); return; }
    try {
      // Resolve Discord user from their access token
      const me = await (await fetch('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: `Bearer ${token}` },
      })).json();
      if (!me.id) { res.writeHead(401, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'invalid token'})); return; }
      const db = require('./database');
      const user = await db.getUser(me.id);
      res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'no-cache'});
      res.end(JSON.stringify({ id: me.id, username: me.username, balance: user.balance }));
    } catch (e) {
      console.error('[activity/me]', e.message);
      res.writeHead(500, {'Content-Type':'application/json'});
      res.end(JSON.stringify({error:'server error'}));
    }
    return;
  }

  // --- Activity: play slots (server-authoritative spin) ---
  if (pathname === '/api/activity/slots' && req.method === 'POST') {
    const authHeader = req.headers['authorization'] || '';
    const token = authHeader.replace(/^Bearer\s+/i, '');
    if (!token) { res.writeHead(401, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'no token'})); return; }
    let body = '';
    req.on('data', c => { body += c; if (body.length > 4096) req.destroy(); });
    req.on('end', async () => {
      try {
        const { bet } = JSON.parse(body || '{}');
        const betN = parseInt(bet, 10);
        if (!betN || betN <= 0 || betN > 150000) {
          res.writeHead(400, {'Content-Type':'application/json'});
          res.end(JSON.stringify({error:'invalid bet (1–150000)'}));
          return;
        }

        // Verify user identity
        const me = await (await fetch('https://discord.com/api/v10/users/@me', {
          headers: { Authorization: `Bearer ${token}` },
        })).json();
        if (!me.id) { res.writeHead(401, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'invalid token'})); return; }

        const db = require('./database');
        const user = await db.getUser(me.id);
        if (user.balance < betN) {
          res.writeHead(400, {'Content-Type':'application/json'});
          res.end(JSON.stringify({error:'insufficient balance', balance: user.balance}));
          return;
        }

        // Server-side RNG (same logic as slots.js)
        const SYMBOLS = [
          { sym: '🍒', mult: 2,  w: 34 },
          { sym: '🍋', mult: 3,  w: 26 },
          { sym: '🍇', mult: 4,  w: 17 },
          { sym: '⭐', mult: 6,  w: 11 },
          { sym: '🌙', mult: 8,  w: 6  },
          { sym: '💎', mult: 12, w: 6  },
        ];
        const TOTAL_W = SYMBOLS.reduce((s, x) => s + x.w, 0);
        const MULT_MAP = Object.fromEntries(SYMBOLS.map(s => [s.sym, s.mult]));
        function rndSym() {
          let r = Math.random() * TOTAL_W;
          for (const s of SYMBOLS) { r -= s.w; if (r <= 0) return s.sym; }
          return SYMBOLS[SYMBOLS.length - 1].sym;
        }
        const grid = Array.from({length:3}, () => [rndSym(),rndSym(),rndSym()]);
        const paylines = [
          {name:'Baris Atas',    c:[grid[0][0],grid[0][1],grid[0][2]]},
          {name:'Baris Tengah',  c:[grid[1][0],grid[1][1],grid[1][2]]},
          {name:'Baris Bawah',   c:[grid[2][0],grid[2][1],grid[2][2]]},
          {name:'Diagonal ╲',   c:[grid[0][0],grid[1][1],grid[2][2]]},
          {name:'Diagonal ╱',   c:[grid[2][0],grid[1][1],grid[0][2]]},
        ];
        const wins = paylines.filter(p => p.c[0]===p.c[1] && p.c[1]===p.c[2]);
        const totalMult = wins.reduce((s,p) => s + MULT_MAP[p.c[0]], 0);
        const payout = Math.floor(betN * totalMult);
        const net = payout - betN;
        await db.updateBalance(me.id, net);
        const updated = await db.getUser(me.id);

        res.writeHead(200, {'Content-Type':'application/json'});
        res.end(JSON.stringify({ grid, wins: wins.map(w=>w.name), payout, net, balance: updated.balance }));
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
  // Discord requires COOP/COEP headers for the activity iframe to load.
  if (pathname.startsWith('/activity')) {
    const sub = pathname === '/activity' || pathname === '/activity/' ? 'index.html' : pathname.slice('/activity/'.length);
    const activityPath = path.join(PUBLIC_DIR, 'activity', sub || 'index.html');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    if (fs.existsSync(activityPath)) {
      return serveFile(res, activityPath);
    }
    // Fallback: serve index.html for SPA routing
    const indexPath = path.join(PUBLIC_DIR, 'activity', 'index.html');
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

function startHttpServer() {
  return new Promise((resolve) => {
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`🌐 Lunera page running at http://0.0.0.0:${PORT}`);
      resolve();
    });
  });
}

module.exports = { startHttpServer };
