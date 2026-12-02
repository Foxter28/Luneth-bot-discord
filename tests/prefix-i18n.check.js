// Self-check for prefix resolution, i18n ID/EN parity, and Activity files.
const fs = require('fs');
const path = require('path');
const assert = require('node:assert');

const dbPath = path.join(__dirname, 'prefix-i18n-check.db');
for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(dbPath + s); } catch {} }
process.env.STREAK_DB_PATH = dbPath;
delete process.env.TURSO_DATABASE_URL;

const en = require('../src/locales/en.json');
const id = require('../src/locales/id.json');
const { normalizeLang, setUserLang, t, tSync, LANG_LABELS } = require('../src/i18n');
const { buildFakeInteraction } = require('../src/prefixAdapter');
const langCmd = require('../src/commands/language');

// 1. i18n key parity: every key in en.json must exist in id.json
const missingInId = Object.keys(en).filter((k) => !(k in id));
assert.deepStrictEqual(missingInId, [], `Missing Indonesian translations: ${missingInId.join(', ')}`);

// 2. normalizeLang handles natural Indonesian/English inputs
assert.strictEqual(normalizeLang('indonesia'), 'id');
assert.strictEqual(normalizeLang('INDO'), 'id');
assert.strictEqual(normalizeLang('bahasa indonesia'), 'id');
assert.strictEqual(normalizeLang('id'), 'id');
assert.strictEqual(normalizeLang('english'), 'en');
assert.strictEqual(normalizeLang('inggris'), 'en');
assert.strictEqual(normalizeLang('en'), 'en');
assert.strictEqual(normalizeLang('klingon'), null);

// 3. Load all commands cleanly and verify no command name collides unexpectedly
const cmdDir = path.join(__dirname, '..', 'src', 'commands');
const cmdFiles = fs.readdirSync(cmdDir).filter((f) => f.endsWith('.js'));
const commands = new Map();
const loaded = [];
for (const f of cmdFiles) {
  const c = require(path.join(cmdDir, f));
  assert.ok(c.data?.name, `${f} missing data.name`);
  assert.strictEqual(typeof c.execute, 'function', `${f} missing execute`);
  loaded.push(c);
  commands.set(c.data.name, c);
}
for (const c of loaded) {
  for (const a of c.aliases || []) {
    if (!commands.has(a.toLowerCase())) commands.set(a.toLowerCase(), c);
  }
}

// Every command must be reachable with "lu<name>" and "lu <name>"
function resolveLu(msg) {
  const trimmed = msg.trim();
  if (!trimmed.toLowerCase().startsWith('lu')) return null;
  const rest = trimmed.slice(2).trim();
  if (!rest) return null;
  const parts = rest.split(/\s+/);
  return { cmd: commands.get(parts[0].toLowerCase()), args: parts.slice(1) };
}

for (const c of loaded) {
  const r1 = resolveLu(`lu${c.data.name}`);
  const r2 = resolveLu(`lu ${c.data.name}`);
  assert.strictEqual(r1?.cmd, c, `lu${c.data.name} failed to resolve`);
  assert.strictEqual(r2?.cmd, c, `lu ${c.data.name} failed to resolve`);
}

// 4. Activity HTML sanity check: no external unpkg.com, no Windows default emojis in HTML/JS
const actHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'activity', 'index.html'), 'utf8');
assert.ok(!actHtml.includes('unpkg.com'), 'Activity must not depend on blocked external CDN');
assert.ok(actHtml.includes("import('./sdk.js')"), 'Activity must load the single-file SDK bundle (proxy cannot serve the multi-file tree)');
assert.ok(/let discordSdk = new DiscordSDK/.test(actHtml), 'discordSdk must be declared in initAuth (strict mode)');
assert.ok(!actHtml.includes('parent never spoke RPC'), 'Activity must not use the misleading raw RPC fallback');

assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'activity', 'sdk.js')), 'public/activity/sdk.js must be built (npm run build:activity-sdk)');
assert.ok(!/[🎰🪙💣⚔️🍒🍋🍇⭐🌙💎👤💰🎉😔]/.test(actHtml), 'Activity must not contain Windows default emojis');
assert.ok(/setInterval\(\(\)\s*=>\s*\{\s*void refresh(All|Balance)\(\);\s*\},\s*\d+\)/.test(actHtml), 'Activity must poll fresh balance');
assert.ok(actHtml.includes('./api/activity/lobby'), 'Activity must load real stat panels from /api/activity/lobby');
assert.ok(actHtml.includes("document.addEventListener('visibilitychange'") && actHtml.includes("window.addEventListener('focus'"), 'Activity must resync balance on focus/visibility');
assert.ok(actHtml.includes('/asset/activity/Luneth%20Anime%20Nightscape%20Banner.png'), 'Activity must show the supplied banner');
assert.ok(/id="ad-slide-[123]"/g.test(actHtml) && (actHtml.match(/id="ad-slide-[123]"/g) || []).length === 3, 'Activity must expose exactly 3 ad slides');
assert.ok(actHtml.includes('data-image=""'), 'Remaining ad slots must stay image-less until the user adds photos');
assert.ok(actHtml.includes('data-image="/asset/activity/poster/photo-1.png"'), 'First ad must use the supplied poster');
assert.ok(actHtml.includes("setInterval(() => showAd(adIndex + 1), 5000)"), 'Ads must rotate automatically');
assert.ok(/lobby: \[[^\]]*'panel-ads'/.test(actHtml), 'Broadcast carousel must live in lobby');
assert.ok(/games: \[[^\]]*'panel-slots'/.test(actHtml), 'Slot gambling must live under Games navigation');
const domIds = new Set([...actHtml.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
const domRefs = [...actHtml.matchAll(/\$\('([^']+)'\)/g)].map(m => m[1]);
const missingDomIds = [...new Set(domRefs.filter(id => !domIds.has(id)))];
assert.deepStrictEqual(missingDomIds, [], `Activity references missing DOM ids: ${missingDomIds.join(', ')}`);


const run = async () => {
  // 5. Execute "lulanguage indonesia" end-to-end via prefixAdapter
  const replies = [];
  const fakeMsg = {
    author: { id: 'langTester', username: 'tester', tag: 'tester#0001' },
    member: null,
    guild: null,
    channel: { id: 'ch1' },
    mentions: { users: new Map(), channels: new Map(), roles: new Map() },
    client: { users: { cache: new Map() } },
    content: 'lulanguage indonesia',
    reply: async (p) => { replies.push(p); return { edit: async () => {} }; },
  };
  const resolved = resolveLu(fakeMsg.content);
  const fi = buildFakeInteraction(fakeMsg, resolved.cmd, resolved.args);
  await langCmd.execute(fi);
  assert.ok(!replies[0].content.includes('undefined'), 'Must never reply with undefined');
  assert.ok(replies[0].content.includes('Bahasa Indonesia'), 'Must confirm Bahasa Indonesia');
  assert.strictEqual(tSync('langTester', 'coin.balance', { symbol: '🪙', user: 'a', balance: '100', coin: 'Coin' }), '🪙 **a** memiliki **100 Coin**');

  // 6. Execute invalid language -> returns lang.invalid without corrupting setting
  const replies2 = [];
  const fakeMsg2 = { ...fakeMsg, content: 'lulanguage klingon', reply: async (p) => { replies2.push(p); return {}; } };
  const r2 = resolveLu(fakeMsg2.content);
  await langCmd.execute(buildFakeInteraction(fakeMsg2, r2.cmd, r2.args));
  assert.ok(!replies2[0].content.includes('undefined'));
  assert.strictEqual(await t('langTester', 'lang.name'), 'Bahasa Indonesia');

  // 7. Single-subcommand auto-selection in prefixAdapter (e.g. "luset @u 50" omits "streak")
  const targetUser = { id: '123456789012345678', username: 'bob', bot: false };
  const setMsg = {
    ...fakeMsg,
    mentions: { users: new Map([['123456789012345678', targetUser]]), channels: new Map(), roles: new Map() },
    content: 'luset <@123456789012345678> 42',
  };
  const setResolved = resolveLu(setMsg.content);
  const setFi = buildFakeInteraction(setMsg, setResolved.cmd, setResolved.args);
  assert.strictEqual(setFi.options.getSubcommand(), 'streak');
  assert.strictEqual(setFi.options.getUser('user').id, '123456789012345678');
  assert.strictEqual(setFi.options.getInteger('value'), 42);

  // Switch back to English and verify
  await setUserLang('langTester', 'en');
  assert.strictEqual(tSync('langTester', 'coin.balance', { symbol: '🪙', user: 'a', balance: '100', coin: 'Coin' }), '🪙 **a** has **100 Coin**');

  // 8. /start onboarding: first-timers get the language picker + role, returning players get the guide only
  const startCmd = require('../src/commands/start');
  const dbModule = require('../src/database');

  const newStartReplies = [];
  const newStartInteraction = {
    user: { id: 'brandNewUser' },
    guild: { id: 'g1' },
    member: null,
    reply: async (p) => { newStartReplies.push(p); return {}; },
    followUp: async () => ({}),
    options: { getString: () => null },
  };
  await startCmd.execute(newStartInteraction);
  assert.ok(newStartReplies[0].embeds.length === 1, 'First /start must show only the language picker');
  assert.strictEqual(newStartReplies[0].components.length, 1, 'First /start must show only the language buttons');
  assert.strictEqual(await dbModule.userExists('brandNewUser'), false, '/start must not register before the language is picked');

  await dbModule.getOrCreateUser('returningUser');
  const returningReplies = [];
  await startCmd.execute({
    user: { id: 'returningUser' },
    guild: { id: 'g1' },
    member: null,
    reply: async (p) => { returningReplies.push(p); return {}; },
    followUp: async () => ({}),
    options: { getString: () => null },
  });
  assert.strictEqual(returningReplies[0].components.length, 1, 'Returning /start must show only the guide select');
  assert.strictEqual(returningReplies[0].components[0].components[0].data.custom_id, 'help_category_select', 'Returning /start must show the guide');
  assert.ok(returningReplies[0].content.includes('sudah terdaftar') || returningReplies[0].content.includes('already registered'), 'Returning /start must say the user is already registered');

  // 9. Onboarding role id is configured for the language button handler
  assert.strictEqual(require('../src/config').specialRoles.newbieRoleId, '1549311883251556352');

  for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(dbPath + s); } catch {} }
  console.log(`✅ prefix & i18n check passed (${cmdFiles.length} commands, ${Object.keys(en).length} keys)`);
};

run().catch((e) => { console.error(e); process.exit(1); });
