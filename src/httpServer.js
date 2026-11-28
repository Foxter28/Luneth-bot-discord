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
