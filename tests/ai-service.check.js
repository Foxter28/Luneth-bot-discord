process.env.STREAK_DB_PATH = ':memory:';
process.env.ADMIN_PASSWORD = 'super-secret-admin-pw';
delete process.env.TURSO_DATABASE_URL;

const assert = require('node:assert');
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const aiService = require('../src/aiService');
const adminHttp = require('../src/adminHttp');
const { EventEmitter } = require('events');

function mockReq(method, url, body = null, headers = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { ...headers };
  req.socket = { remoteAddress: '127.0.0.1' };
  req.destroy = () => {};
  process.nextTick(() => {
    if (body !== null) req.emit('data', Buffer.from(JSON.stringify(body)));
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
  await aiService.loadAiSettings(true);

  const botUser = { id: '999999999999999999' };
  const client = { user: botUser };

  // Build mock guild with public text, voice, and private staff channels
  const publicText = {
    id: '111111111111111111',
    name: 'general',
    type: ChannelType.GuildText,
    topic: 'Obrolan umum',
    isVoiceBased: () => false,
    permissionsFor: () => ({ has: () => true }),
  };
  const publicVoice = {
    id: '222222222222222222',
    name: 'Voice Santai',
    type: ChannelType.GuildVoice,
    isVoiceBased: () => true,
    members: new Map(),
    permissionsFor: () => ({ has: () => true }),
  };
  const staffOnly = {
    id: '333333333333333333',
    name: 'staff-rahasia',
    type: ChannelType.GuildText,
    isVoiceBased: () => false,
    permissionsFor: (m) => ({ has: () => Boolean(m?.isAdmin) }),
  };
  const updateChannel = {
    id: '444444444444444444',
    name: 'update-luneth',
    type: ChannelType.GuildAnnouncement,
    isVoiceBased: () => false,
    permissionsFor: () => ({ has: () => true }),
  };

  const guild = {
    id: '1416799484511391754',
    name: 'Lunera',
    ownerId: '777777777777777777',
    memberCount: 150,
    createdAt: new Date('2024-08-01T00:00:00Z'),
    channels: { cache: new Map([
      [publicText.id, publicText],
      [publicVoice.id, publicVoice],
      [staffOnly.id, staffOnly],
      [updateChannel.id, updateChannel],
    ]) },
    roles: { cache: new Map([
      ['1416799484511391754', { id: '1416799484511391754', name: '@everyone', position: 0, managed: false }],
      ['888888888888888888', { id: '888888888888888888', name: 'Owner', position: 10, managed: false }],
      ['888888888888888889', { id: '888888888888888889', name: 'Luneth Player', position: 2, managed: false }],
    ]) },
  };

  const normalMember = {
    id: '555555555555555555',
    displayName: 'Budi',
    isAdmin: false,
    permissions: { has: () => false },
    roles: { highest: { name: 'Luneth Player' } },
  };
  const adminMember = {
    id: '777777777777777777',
    displayName: 'OwnerChan',
    isAdmin: true,
    permissions: { has: (p) => p === PermissionFlagsBits.Administrator },
    roles: { highest: { name: 'Owner' } },
  };

  // 1. Context filters out private staff channel for normal members
  const memberCtx = aiService.buildServerContext(guild, normalMember);
  assert.ok(memberCtx.channelsText.includes('<#111111111111111111>'));
  assert.ok(memberCtx.channelsText.includes('<#222222222222222222>'));
  assert.ok(!memberCtx.channelsText.includes('staff-rahasia'), 'private channel must not leak to regular member');

  // 2. Normal mention in enabled channel passes gate
  let gate = await aiService.shouldRespondToMessage({
    guild,
    channel: publicText,
    channelId: publicText.id,
    author: { id: normalMember.id, bot: false },
    member: normalMember,
    content: '<@999999999999999999> cara mabar dimana?',
    mentions: { users: new Map([[botUser.id, botUser]]), roles: new Map(), everyone: false },
  }, client);
  assert.strictEqual(gate.ok, true);

  // 3. Channel OFF blocks channel AND its threads
  await aiService.setChannelDisabled(updateChannel.id, true);
  gate = await aiService.shouldRespondToMessage({
    guild,
    channel: updateChannel,
    channelId: updateChannel.id,
    author: { id: normalMember.id, bot: false },
    member: normalMember,
    content: '<@999999999999999999> halo',
    mentions: { users: new Map([[botUser.id, botUser]]), roles: new Map(), everyone: false },
  }, client);
  assert.strictEqual(gate.ok, false);
  assert.strictEqual(gate.reason, 'channel_disabled');

  gate = await aiService.shouldRespondToMessage({
    guild,
    channel: { id: '444444444444444499', parentId: updateChannel.id },
    channelId: '444444444444444499',
    author: { id: normalMember.id, bot: false },
    member: normalMember,
    content: '<@999999999999999999> halo di thread',
    mentions: { users: new Map([[botUser.id, botUser]]), roles: new Map(), everyone: false },
  }, client);
  assert.strictEqual(gate.ok, false);
  assert.strictEqual(gate.reason, 'channel_disabled');

  // 4. Anti-announcement guard: @everyone or admin role ping stays silent even in enabled channel
  gate = await aiService.shouldRespondToMessage({
    guild,
    channel: publicText,
    channelId: publicText.id,
    author: { id: adminMember.id, bot: false },
    member: adminMember,
    content: '@everyone Hallo guys, bot <@999999999999999999> update!',
    mentions: { users: new Map([[botUser.id, botUser]]), roles: new Map(), everyone: true },
  }, client);
  assert.strictEqual(gate.ok, false);
  assert.strictEqual(gate.reason, 'everyone_here_ping');

  // 5. Admin HTTP /api/admin/ai GET & PUT work and persist knowledge
  const loginRes = mockRes();
  await adminHttp.handleAdminRequest(
    mockReq('POST', '/api/admin/login', { password: 'super-secret-admin-pw' }),
    loginRes,
    '/api/admin/login'
  );
  assert.strictEqual(loginRes.status, 200);
  const cookie = loginRes.headers['Set-Cookie'].split(';')[0];

  const putRes = mockRes();
  await adminHttp.handleAdminRequest(
    mockReq('PUT', '/api/admin/ai', {
      ai: {
        enabled: true,
        serverStory: 'Lunera berdiri tahun 2024 sebagai tempat nongkrong santai.',
        roleGuide: 'Owner -> Admin -> Member',
        disabledChannels: [updateChannel.id, publicVoice.id],
      },
    }, { cookie }),
    putRes,
    '/api/admin/ai'
  );
  assert.strictEqual(putRes.status, 200);
  const saved = JSON.parse(putRes.body).ai;
  assert.strictEqual(saved.serverStory, 'Lunera berdiri tahun 2024 sebagai tempat nongkrong santai.');
  assert.ok(saved.disabledChannels.includes(publicVoice.id));

  const sysPrompt = aiService.buildSystemInstruction(guild, normalMember);
  assert.ok(sysPrompt.includes('Lunera berdiri tahun 2024'));
  assert.ok(sysPrompt.includes('Owner -> Admin -> Member'));

  // 6. Sticker parsing: sticker-first drops sticker before text, fake IDs are ignored
  const guildWithSticker = {
    ...guild,
    stickers: { cache: new Map([['123456789012345678', { id: '123456789012345678', name: 'ngakak', available: true }]]) },
  };
  const p1 = aiService.parseAiReplyParts('[STICKER:123456789012345678]\nwkwk kocak banget sih', guildWithSticker);
  assert.strictEqual(p1.stickerId, '123456789012345678');
  assert.strictEqual(p1.stickerFirst, true);
  assert.strictEqual(p1.cleanText, 'wkwk kocak banget sih');

  const p2 = aiService.parseAiReplyParts('iya bener juga [STICKER:123456789012345678]', guildWithSticker);
  assert.strictEqual(p2.stickerId, '123456789012345678');
  assert.strictEqual(p2.stickerFirst, false);
  assert.strictEqual(p2.cleanText, 'iya bener juga');

  const p3 = aiService.parseAiReplyParts('[STICKER:999999999999999999] halo', guildWithSticker);
  assert.strictEqual(p3.stickerId, null);
  assert.strictEqual(p3.cleanText, 'halo');

  // 7. Sparing emote/sticker prompt rule + organic daily-capped welcome logic
  assert.ok(sysPrompt.includes('JANGAN sering memakai stiker atau custom emote'));
  for (const r of [0, 0.24, 0.5, 0.74, 0.99]) {
    const lim = aiService.pickDailyWelcomeLimit(() => r);
    assert.ok([0, 1, 2].includes(lim));
  }
  assert.strictEqual(
    aiService.evaluateWelcomeEligibility({ state: { date: '2026-12-17', limit: 0, count: 0, lastGreetAt: 0 } }).reason,
    'quiet_day'
  );
  assert.strictEqual(
    aiService.evaluateWelcomeEligibility({ state: { date: '2026-12-17', limit: 1, count: 1, lastGreetAt: 0 } }).reason,
    'daily_limit_reached'
  );
  assert.strictEqual(
    aiService.evaluateWelcomeEligibility({
      state: { date: '2026-12-17', limit: 2, count: 1, lastGreetAt: 1000 },
      now: 1000 + 60_000,
      randomFn: () => 0.1,
    }).reason,
    'cooldown'
  );
  assert.strictEqual(
    aiService.evaluateWelcomeEligibility({
      state: { date: '2026-12-17', limit: 2, count: 0, lastGreetAt: 0 },
      now: 10_000_000,
      randomFn: () => 0.95,
    }).reason,
    'random_skip'
  );
  assert.strictEqual(
    aiService.evaluateWelcomeEligibility({
      state: { date: '2026-12-17', limit: 2, count: 1, lastGreetAt: 1000 },
      now: 1000 + aiService.WELCOME_MIN_GAP_MS + 1000,
      randomFn: () => 0.2,
    }).allowed,
    true
  );

  // Welcome channel resolution skips disabled channels
  const resolved = aiService.resolveWelcomeChannel(guild, { ...saved, welcomeChannelId: '' });
  assert.strictEqual(resolved.id, publicText.id);
  const resolvedDisabled = aiService.resolveWelcomeChannel(guild, { ...saved, welcomeChannelId: updateChannel.id });
  assert.strictEqual(resolvedDisabled, null);

  const day1 = await aiService.loadWelcomeState('2026-12-17', () => 0.99);
  assert.strictEqual(day1.date, '2026-12-17');
  assert.strictEqual(day1.limit, 2);
  const day2 = await aiService.loadWelcomeState('2026-12-18', () => 0.0);
  assert.strictEqual(day2.date, '2026-12-18');
  assert.strictEqual(day2.limit, 0);

  // 8. Recent channel context + organic chime-in eligibility
  const mockChannelWithHistory = {
    ...publicText,
    guild,
    messages: {
      fetch: async () => new Map([
        ['m3', { id: 'm3', content: 'pesan sekarang', createdTimestamp: 300, author: { id: 'u1', bot: false, username: 'Ayu' } }],
        ['m1', { id: 'm1', content: 'kalian main apa?', createdTimestamp: 100, author: { id: 'u1', bot: false, username: 'Ayu' } }],
        ['m_bot', { id: 'm_bot', content: 'ignored bot', createdTimestamp: 150, author: { id: 'other_bot', bot: true, username: 'Other' } }],
        ['m2', { id: 'm2', content: 'lagi main lunethle nih', createdTimestamp: 200, author: { id: 'u2', bot: false, username: 'Budi' } }],
      ]),
    },
  };
  const recent = await aiService.fetchRecentChannelContext(mockChannelWithHistory, botUser.id, 'm3', 15);
  assert.deepStrictEqual(recent, ['Ayu: kalian main apa?', 'Budi: lagi main lunethle nih']);

  assert.strictEqual(aiService.isChimeChannelAllowed({ ...publicText, guild }, saved), true);
  assert.strictEqual(aiService.isChimeChannelAllowed({ ...updateChannel, guild }, saved), false);
  assert.strictEqual(aiService.isChimeChannelAllowed({ id: '777777777777777777', name: 'ticket-001', guild }, saved), false);
  assert.strictEqual(
    aiService.isChimeChannelAllowed({ ...publicText, guild }, { ...saved, chimeChannelMode: 'whitelist', chimeChannels: ['888888888888888888'] }),
    false
  );
  assert.strictEqual(
    aiService.isChimeChannelAllowed({ ...publicText, guild }, { ...saved, chimeChannelMode: 'whitelist', chimeChannels: [publicText.id] }),
    true
  );

  const activeStats = { msgCount: 5, authors: new Set(['u1', 'u2']), lastChimeAt: 0 };
  assert.strictEqual(aiService.evaluateChimeEligibility({ stats: activeStats, dailyCount: 8, dailyLimit: 8 }).reason, 'daily_limit');
  assert.strictEqual(
    aiService.evaluateChimeEligibility({ stats: activeStats, lastGlobalAt: 1000, cooldownMinutes: 15, now: 2000 }).reason,
    'global_cooldown'
  );
  assert.strictEqual(
    aiService.evaluateChimeEligibility({ stats: { msgCount: 2, authors: new Set(['u1', 'u2']), lastChimeAt: 0 }, now: 10_000_000 }).reason,
    'not_active_enough'
  );
  assert.strictEqual(
    aiService.evaluateChimeEligibility({ stats: activeStats, now: 10_000_000, randomFn: () => 0.9 }).reason,
    'random_skip'
  );
  assert.strictEqual(
    aiService.evaluateChimeEligibility({ stats: activeStats, now: 10_000_000, randomFn: () => 0.05 }).allowed,
    true
  );

  // 9. Sanitize malformed emote tags (<:-p>), unknown emote IDs, and em-dashes (—)
  const guildWithEmote = {
    ...guildWithSticker,
    emojis: { cache: new Map([['111122223333444455', { id: '111122223333444455', name: 'luneth' }]]) },
  };
  const p4 = aiService.parseAiReplyParts(
    'iya — bener banget <:-p> <:fake:999999999999999999> <:luneth:111122223333444455>',
    guildWithEmote
  );
  assert.strictEqual(p4.cleanText, 'iya, bener banget <:luneth:111122223333444455>');
  assert.ok(!p4.cleanText.includes('—'));
  assert.ok(!p4.cleanText.includes('<:-p>'));

  console.log('All AI service checks passed ✅');
  process.exit(0);
})().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
