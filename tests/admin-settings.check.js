process.env.STREAK_DB_PATH = ':memory:';
process.env.ADMIN_PASSWORD = 'super-secret-admin-pw';
delete process.env.TURSO_DATABASE_URL;

const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const config = require('../src/config');
const i18n = require('../src/i18n');
const settingsStore = require('../src/settingsStore');
const adminHttp = require('../src/adminHttp');

function mockReq(method, url, body = null, headers = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { ...headers };
  req.socket = { remoteAddress: '127.0.0.1' };
  req.destroy = () => {};
  process.nextTick(() => {
    if (body !== null) {
      req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
    }
    req.emit('end');
  });
  return req;
}

function mockRes() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(s, h = {}) { this.status = s; this.headers = h; },
    end(b = '') { this.body = String(b); },
  };
}

(async () => {
  await new Promise((r) => setTimeout(r, 300));

  // 1. HTML syntax check for inline script in public/admin.html
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.html'), 'utf8');
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'public/admin.html must contain inline script');
  new Function(scriptMatch[1]); // throws SyntaxError if invalid JS

  // 2. Serve /admin HTML
  {
    const req = mockReq('GET', '/admin');
    const res = mockRes();
    const handled = await adminHttp.handleAdminRequest(req, res, '/admin');
    assert.strictEqual(handled, true);
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(res.status, 200);
    assert.ok(res.body.includes('Luneth Admin Settings'));
  }

  // 3. Unauthenticated request is rejected
  {
    const req = mockReq('GET', '/api/admin/settings');
    const res = mockRes();
    await adminHttp.handleAdminRequest(req, res, '/api/admin/settings');
    assert.strictEqual(res.status, 401);
  }

  // 4. Wrong password rejected
  {
    const req = mockReq('POST', '/api/admin/login', { password: 'wrong' });
    const res = mockRes();
    await adminHttp.handleAdminRequest(req, res, '/api/admin/login');
    assert.strictEqual(res.status, 401);
  }

  // 5. Correct password returns cookie
  let cookieHeader = '';
  {
    const req = mockReq('POST', '/api/admin/login', { password: 'super-secret-admin-pw' });
    const res = mockRes();
    await adminHttp.handleAdminRequest(req, res, '/api/admin/login');
    assert.strictEqual(res.status, 200);
    const setCookie = res.headers['Set-Cookie'];
    assert.ok(setCookie && setCookie.includes('luneth_admin='));
    cookieHeader = setCookie.split(';')[0];
  }

  // 6. Snapshot loads commands & defaults
  {
    const req = mockReq('GET', '/api/admin/settings', null, { cookie: cookieHeader });
    const res = mockRes();
    await adminHttp.handleAdminRequest(req, res, '/api/admin/settings');
    assert.strictEqual(res.status, 200);
    const data = JSON.parse(res.body);
    assert.ok(Array.isArray(data.commands) && data.commands.length >= 40);
    assert.strictEqual(data.configCurrent.dailyAmount, 500);
  }

  // 7. Save config override updates live config object and persists in DB
  {
    const req = mockReq('PUT', '/api/admin/config', { config: { dailyAmount: 777, streak: { restoreCost: 2500 } } }, { cookie: cookieHeader });
    const res = mockRes();
    await adminHttp.handleAdminRequest(req, res, '/api/admin/config');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(config.dailyAmount, 777);
    assert.strictEqual(config.streak.restoreCost, 2500);

    // Reload from DB to verify persistence
    await settingsStore.loadOverrides(true);
    assert.strictEqual(config.dailyAmount, 777);
    assert.strictEqual(config.streak.restoreCost, 2500);
  }

  // 8. Save locale override updates i18n immediately and reset restores default
  {
    const req = mockReq('PUT', '/api/admin/locales', { both: { id: { 'help.daily': 'Klaim harian custom!' } } }, { cookie: cookieHeader });
    const res = mockRes();
    await adminHttp.handleAdminRequest(req, res, '/api/admin/locales');
    assert.strictEqual(res.status, 200);
    await i18n.setUserLang('admin-tester', 'id');
    assert.strictEqual(i18n.tSync('admin-tester', 'help.daily'), 'Klaim harian custom!');

    const reqReset = mockReq('POST', '/api/admin/locales/reset', { lang: 'all' }, { cookie: cookieHeader });
    const resReset = mockRes();
    await adminHttp.handleAdminRequest(reqReset, resReset, '/api/admin/locales/reset');
    assert.strictEqual(resReset.status, 200);
    assert.notStrictEqual(i18n.tSync('admin-tester', 'help.daily'), 'Klaim harian custom!');
  }

  // 9. Reset config restores original defaults
  {
    const req = mockReq('POST', '/api/admin/config/reset', {}, { cookie: cookieHeader });
    const res = mockRes();
    await adminHttp.handleAdminRequest(req, res, '/api/admin/config/reset');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(config.dailyAmount, 500);
    assert.strictEqual(config.streak.restoreCost, 5000);
  }

  console.log('All admin settings checks passed ✅');
  process.exit(0);
})().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
