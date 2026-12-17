/**
 * Luneth AI Service — Gemini-powered server assistant.
 *
 * - Responds only when @mentioned or when a user replies to a Luneth message.
 * - Supports per-channel On/Off (blacklist stored in global_settings: ai_settings),
 *   covering both text channels, threads (inherits parent channel), and Voice
 *   channel text-in-voice chats.
 * - Anti-announcement guard: ignores broadcasts containing @everyone/@here or
 *   mass role pings from Staff/Admin even inside enabled channels.
 * - Server context is built live from Discord (channels filtered by the sender's
 *   ViewChannel permission so staff channels never leak) + custom knowledge
 *   (persona, Lunera story, role hierarchy guide, FAQ) edited via /admin.
 */
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const db = require('./database');
const settingsStore = require('./settingsStore');
const { wibDateStr } = require('./streakService');

const AI_SETTING_KEY = 'ai_settings';
const AI_WELCOME_STATE_KEY = 'ai_welcome_state';
const WELCOME_DAILY_POOL = [0, 1, 1, 2]; // 25% quiet day (0), 50% 1 greet, 25% 2 greets
const WELCOME_MIN_GAP_MS = 2 * 60 * 60 * 1000;

const DEFAULT_AI_SETTINGS = {
  enabled: true,
  model: 'gemini-flash-lite-latest',
  cooldownSeconds: 8,
  ignoreEveryoneHere: true,
  welcomeEnabled: true,
  welcomeChannelId: '',
  disabledChannels: [], // channel IDs where AI stays silent
  persona:
    'Kamu adalah Luneth, asisten AI resmi server Discord Lunera. Gaya bicaramu ramah, santai, sopan, dan membantu. Jawab dalam bahasa yang sama dengan penanya (Indonesia atau English) secara ringkas dan jelas.',
  serverStory: '',
  roleGuide: '',
  extraFaq: '',
};

const RETIRED_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
]);

let aiSettings = { ...DEFAULT_AI_SETTINGS };
let settingsLoaded = false;
let lastAiError = null;
const userCooldowns = new Map(); // userId -> lastReplyMs

function isPlainObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function sanitizeAiSettings(raw) {
  const base = { ...DEFAULT_AI_SETTINGS };
  if (!isPlainObj(raw)) return base;

  if (typeof raw.enabled === 'boolean') base.enabled = raw.enabled;
  if (typeof raw.ignoreEveryoneHere === 'boolean') base.ignoreEveryoneHere = raw.ignoreEveryoneHere;
  if (typeof raw.welcomeEnabled === 'boolean') base.welcomeEnabled = raw.welcomeEnabled;

  const wc = String(raw.welcomeChannelId || '').trim();
  if (!wc || /^\d{15,22}$/.test(wc)) {
    base.welcomeChannelId = wc;
  }

  const model = String(raw.model || '').trim();
  if (model) {
    base.model = RETIRED_MODELS.has(model) ? DEFAULT_AI_SETTINGS.model : model;
  }

  const cd = Number(raw.cooldownSeconds);
  if (Number.isFinite(cd) && cd >= 0 && cd <= 300) {
    base.cooldownSeconds = Math.round(cd);
  }

  if (Array.isArray(raw.disabledChannels)) {
    base.disabledChannels = [...new Set(
      raw.disabledChannels.map((id) => String(id || '').trim()).filter((id) => /^\d{15,22}$/.test(id))
    )];
  }

  for (const field of ['persona', 'serverStory', 'roleGuide', 'extraFaq']) {
    if (typeof raw[field] === 'string') {
      base[field] = raw[field].slice(0, 8000);
    }
  }

  return base;
}

async function loadAiSettings(force = false) {
  if (settingsLoaded && !force) return aiSettings;
  const raw = await db.getSetting(AI_SETTING_KEY, null).catch(() => null);
  if (raw) {
    try {
      aiSettings = sanitizeAiSettings(JSON.parse(raw));
    } catch {
      aiSettings = { ...DEFAULT_AI_SETTINGS };
    }
  } else {
    aiSettings = { ...DEFAULT_AI_SETTINGS };
  }
  settingsLoaded = true;
  return aiSettings;
}

function getAiSettings() {
  return { ...aiSettings, disabledChannels: [...aiSettings.disabledChannels] };
}

async function saveAiSettings(patch) {
  await loadAiSettings();
  const merged = sanitizeAiSettings({ ...aiSettings, ...(isPlainObj(patch) ? patch : {}) });
  await db.setSetting(AI_SETTING_KEY, JSON.stringify(merged));
  aiSettings = merged;
  return getAiSettings();
}

async function setChannelDisabled(channelId, disabled) {
  await loadAiSettings();
  const id = String(channelId || '').trim();
  if (!id) return getAiSettings();
  const set = new Set(aiSettings.disabledChannels);
  if (disabled) set.add(id);
  else set.delete(id);
  return saveAiSettings({ disabledChannels: Array.from(set) });
}

function isChannelDisabled(channel) {
  if (!channel) return false;
  const set = new Set(aiSettings.disabledChannels);
  if (set.has(channel.id)) return true;
  // Threads inherit the disabled state of their parent channel (e.g. #update-luneth).
  if (channel.parentId && set.has(channel.parentId)) return true;
  return false;
}

// Check if the message is directed at Luneth and passes all safety gates.
async function shouldRespondToMessage(message, client) {
  if (!message || !message.guild || message.author?.bot) return { ok: false, reason: 'non_guild_or_bot' };
  if (!client?.user) return { ok: false, reason: 'no_client' };

  await loadAiSettings();
  if (!aiSettings.enabled) return { ok: false, reason: 'disabled_globally' };

  // Trigger: direct @mention of the bot OR reply to one of the bot's messages.
  const isMentioned = message.mentions?.users?.has(client.user.id);
  let isReplyToBot = false;
  let repliedMsg = null;
  if (!isMentioned && message.reference?.messageId) {
    repliedMsg = await message.fetchReference().catch(() => null);
    if (repliedMsg?.author?.id === client.user.id) {
      isReplyToBot = true;
    }
  }
  if (!isMentioned && !isReplyToBot) return { ok: false, reason: 'not_triggered' };

  // Channel On/Off check (covers text channels, threads, and voice text-in-voice).
  if (isChannelDisabled(message.channel)) {
    return { ok: false, reason: 'channel_disabled' };
  }

  // Anti-announcement guard: ignore @everyone/@here or Staff mass role pings.
  if (aiSettings.ignoreEveryoneHere) {
    if (message.mentions?.everyone) return { ok: false, reason: 'everyone_here_ping' };
    const isStaff = Boolean(
      message.member?.permissions?.has(PermissionFlagsBits.Administrator) ||
      message.guild.ownerId === message.author.id
    );
    const hasRolePing = (message.mentions?.roles?.size || 0) > 0;
    if (isStaff && hasRolePing) {
      return { ok: false, reason: 'staff_role_broadcast' };
    }
  }

  // Cooldown per user to protect Gemini Free rate limits.
  const cdMs = (aiSettings.cooldownSeconds || 0) * 1000;
  if (cdMs > 0) {
    const last = userCooldowns.get(message.author.id) || 0;
    if (Date.now() - last < cdMs) {
      return { ok: false, reason: 'cooldown' };
    }
  }

  return { ok: true, isReplyToBot, repliedMsg };
}

function channelTypeLabel(type) {
  if (type === ChannelType.GuildVoice) return 'Voice';
  if (type === ChannelType.GuildStageVoice) return 'Stage';
  if (type === ChannelType.GuildAnnouncement) return 'Announcement';
  if (type === ChannelType.GuildForum) return 'Forum';
  return 'Text';
}

// Build live Discord server context filtered by the asking member's permissions
// so private/staff channels are never exposed to regular members.
function buildServerContext(guild, member) {
  const createdStr = guild.createdAt
    ? new Intl.DateTimeFormat('id-ID', {
        dateStyle: 'long',
        timeZone: 'Asia/Jakarta',
      }).format(guild.createdAt)
    : 'tidak diketahui';

  const channelsOut = [];
  for (const ch of guild.channels.cache.values()) {
    if (!ch || ch.type === ChannelType.GuildCategory || ch.isThread?.()) continue;
    const perms = member ? ch.permissionsFor(member) : null;
    if (perms && !perms.has(PermissionFlagsBits.ViewChannel)) continue;

    const label = channelTypeLabel(ch.type);
    const parent = ch.parent?.name ? ` [${ch.parent.name}]` : '';
    const topic = ch.topic ? ` — Topik: ${String(ch.topic).replace(/\s+/g, ' ').slice(0, 120)}` : '';
    let voiceNote = '';
    if (ch.isVoiceBased?.() && ch.members) {
      const humans = Array.from(ch.members.values()).filter((m) => !m.user?.bot).length;
      if (humans > 0) voiceNote = ` (${humans} orang sedang di voice)`;
    }
    channelsOut.push(`- <#${ch.id}> | nama: #${ch.name} | tipe: ${label}${parent}${voiceNote}${topic}`);
  }

  const rolesSorted = Array.from(guild.roles.cache.values())
    .filter((r) => r.id !== guild.id && !r.managed)
    .sort((a, b) => b.position - a.position)
    .slice(0, 30)
    .map((r) => `- ${r.name} (ID: ${r.id}, pos: ${r.position})`);

  const isOwner = guild.ownerId === member?.id;
  const isAdmin = Boolean(member?.permissions?.has(PermissionFlagsBits.Administrator));
  const senderTopRole = member?.roles?.highest?.name || 'Member';
  const senderStatus = isOwner ? 'Owner Server' : isAdmin ? 'Administrator/Staff' : 'Member Biasa';

  const cmdList = settingsStore
    .listCommandMeta()
    .filter((c) => isAdmin || !c.adminOnly)
    .map((c) => `/${c.name}: ${c.description}`)
    .join('\n');

  const emojisOut = [];
  if (guild.emojis?.cache) {
    for (const e of guild.emojis.cache.values()) {
      if (!e || e.available === false) continue;
      const tag = e.animated ? `<a:${e.name}:${e.id}>` : `<:${e.name}:${e.id}>`;
      emojisOut.push(`${tag} (${e.name})`);
      if (emojisOut.length >= 80) break;
    }
  }

  const stickersOut = [];
  if (guild.stickers?.cache) {
    for (const s of guild.stickers.cache.values()) {
      if (!s || s.available === false) continue;
      const meta = [s.tags, s.description].filter(Boolean).join(' · ').slice(0, 60);
      stickersOut.push(`- ${s.name}${meta ? ` (${meta})` : ''} | ID: ${s.id}`);
      if (stickersOut.length >= 40) break;
    }
  }

  return {
    createdStr,
    channelsText: channelsOut.slice(0, 80).join('\n') || '(tidak ada channel terbaca)',
    rolesText: rolesSorted.join('\n') || '(tidak ada role)',
    emojisText: emojisOut.join(', '),
    stickersText: stickersOut.join('\n'),
    senderInfo: `${member?.displayName || 'Member'} | Status: ${senderStatus} | Role tertinggi: ${senderTopRole}`,
    cmdList,
  };
}

function buildSystemInstruction(guild, member) {
  const ctx = buildServerContext(guild, member);
  const parts = [
    aiSettings.persona || DEFAULT_AI_SETTINGS.persona,
    '',
    'ATURAN PENTING:',
    '1. Ngobrol sewajarnya. Jangan memaksa menyebut atau menyuruh member ke channel tertentu jika tidak ditanya atau tidak relevan dengan obrolan. HANYA gunakan tag <#ID> (dari daftar channel di bawah) ketika member memang bertanya tempatnya atau butuh diarahkan ke sana. JANGAN PERNAH mengarang ID channel atau ID role sendiri.',
    '2. Untuk menyebut role, gunakan nama role atau <@&ROLE_ID> hanya jika perlu dan ID-nya ada di daftar role di bawah. Jangan gunakan @everyone atau @here.',
    '3. Jika kamu tidak tahu jawaban pastinya, bilang saja jujur dengan santai (atau sarankan tanya ke staff kalau memang soal teknis server).',
    '4. Jawaban ringkas dan enak dibaca di chat Discord (maksimal ~1500 karakter).',
    '5. DILARANG memakai emoji standar/bawaan HP/Windows (seperti 😂, 😊, 🔥, 🌙, 👍, 🎉, dll.) dan JANGAN mengirim link GIF. Jika benar-benar butuh ekspresi, gunakan HANYA Custom Emote Server atau Stiker Server dari daftar di bawah.',
    '6. JANGAN sering memakai stiker atau custom emote! Sebagian besar balasanmu (~80%+) cukup teks biasa saja tanpa emote dan tanpa stiker agar tidak terasa seperti spam. Pakai stiker atau custom emote HANYA sesekali saat momennya sangat pas (misal menertawakan candaan lucu atau reaksi kaget), dan maksimal 1 stiker ATAU 1 custom emote saja (jangan dua-duanya sekaligus). Untuk stiker, tulis persis [STICKER:ID_STIKER] di baris paling awal sebelum teks balasanmu.',
    '',
    '=== INFO SERVER OTOMATIS ===',
    `Nama Server: ${guild.name}`,
    `Didirikan sejak: ${ctx.createdStr}`,
    `Total Member: ${guild.memberCount || 'tidak diketahui'}`,
    `Penanya saat ini: ${ctx.senderInfo}`,
    '',
    '=== DAFTAR CHANNEL & VOICE YANG BOLEH DIAKSES PENANYA ===',
    ctx.channelsText,
    '',
    '=== DAFTAR ROLE SERVER (URUT DARI TERTINGGI KE TERENDAH) ===',
    ctx.rolesText,
    '',
    '=== DAFTAR COMMAND BOT LUNETH ===',
    ctx.cmdList,
  ];

  if (ctx.emojisText) {
    parts.push('', '=== CUSTOM EMOTE SERVER (PAKAI SESEKALI SAJA, JANGAN TIAP CHAT) ===', ctx.emojisText);
  }
  if (ctx.stickersText) {
    parts.push('', '=== STIKER SERVER (PAKAI SESEKALI SAJA SAAT REAKSI PAS, PAKAI [STICKER:ID]) ===', ctx.stickersText);
  }
  if (aiSettings.serverStory.trim()) {
    parts.push('', '=== SEJARAH & CERITA SERVER (CUSTOM ADMIN) ===', aiSettings.serverStory.trim());
  }
  if (aiSettings.roleGuide.trim()) {
    parts.push('', '=== PENJELASAN STRUKTUR ROLE (CUSTOM ADMIN) ===', aiSettings.roleGuide.trim());
  }
  if (aiSettings.extraFaq.trim()) {
    parts.push('', '=== ATURAN, EVENT & FAQ TAMBAHAN (CUSTOM ADMIN) ===', aiSettings.extraFaq.trim());
  }

  return parts.join('\n');
}

async function listSupportedModels(apiKey) {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(data.models)) return [];
    return data.models
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function callGeminiApi(systemInstruction, contents) {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim().replace(/^['"]|['"]$/g, '');
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY belum diatur di environment server (.env atau Fly.io Secrets).');
  }

  const primaryModel = aiSettings.model || DEFAULT_AI_SETTINGS.model;
  const fallbacks = [
    'gemini-flash-lite-latest',
    'gemini-flash-latest',
    'gemini-3-flash-preview',
    'gemini-3.5-flash-lite',
    'gemma-4-26b-a4b-it',
  ];
  const modelsToTry = [...new Set([primaryModel, ...fallbacks])];

  const errors = [];
  for (const model of modelsToTry) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const isGemma = model.startsWith('gemma-');
    const payloadContents = isGemma
      ? [
          { role: 'user', parts: [{ text: `${systemInstruction}\n\nPertanyaan user:` }] },
          ...contents,
        ]
      : contents;

    const body = {
      contents: payloadContents,
      generationConfig: { maxOutputTokens: 1500 },
    };
    if (!isGemma && systemInstruction) {
      body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      const text = data?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || '')
        .join('')
        .trim();
      if (text) {
        lastAiError = null;
        return text;
      }
      const finishReason = data?.candidates?.[0]?.finishReason || 'UNKNOWN';
      errors.push(`[${model}] respons kosong (${finishReason})`);
      continue;
    }

    const msg = data?.error?.message || `HTTP ${res.status}`;
    errors.push(`[${model}] ${msg}`);
    // Invalid API key / permission error won't be fixed by trying another model.
    if (res.status === 401 || res.status === 403) break;
  }

  const combined = errors.join(' | ');
  lastAiError = { message: combined, at: Date.now() };
  throw new Error(combined || 'Gagal menghubungi Gemini API.');
}

async function testGeminiConnection() {
  await loadAiSettings();
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim().replace(/^['"]|['"]$/g, '');
  try {
    const reply = await callGeminiApi(
      'Kamu adalah Luneth AI. Jawab 1 kalimat singkat dalam Bahasa Indonesia.',
      [{ role: 'user', parts: [{ text: 'Tes koneksi, apakah kamu aktif?' }] }]
    );
    return { ok: true, model: aiSettings.model, reply };
  } catch (err) {
    const avail = apiKey ? await listSupportedModels(apiKey) : [];
    const hint = avail.length
      ? `\n\nModel yang tersedia di API key kamu: ${avail.slice(0, 12).join(', ')}`
      : '';
    throw new Error(err.message + hint);
  }
}

function getLastAiError() {
  return lastAiError;
}

// Parse [STICKER:ID] markers from AI output and detect if the sticker should be
// dropped first as a standalone reaction before the follow-up text message.
function parseAiReplyParts(rawText, guild) {
  const text = String(rawText || '').trim();
  const match = text.match(/\[STICKER:(\d{15,22})\]/i);
  let stickerId = null;
  let stickerFirst = false;

  if (match) {
    const candidate = match[1];
    if (guild?.stickers?.cache?.has(candidate)) {
      stickerId = candidate;
      stickerFirst = match.index === 0;
    }
  }

  let cleanText = text.replace(/\[STICKER:(\d{15,22})\]/gi, '').trim();
  if (cleanText.length > 1950) {
    cleanText = cleanText.slice(0, 1945) + '…';
  }
  return { stickerId, stickerFirst, cleanText };
}

async function handleAiMessage(message, client) {
  const gate = await shouldRespondToMessage(message, client);
  if (!gate.ok) return false;

  const cleanPrompt = String(message.content || '')
    .replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '')
    .trim();

  if (!cleanPrompt && !gate.repliedMsg) {
    await message.reply({
      content: 'Hai! Ada yang mau ditanyain atau dibahas? Ngobrol aja langsung ya.',
      allowedMentions: { repliedUser: true, parse: [] },
    }).catch(() => {});
    userCooldowns.set(message.author.id, Date.now());
    return true;
  }

  userCooldowns.set(message.author.id, Date.now());
  await message.channel.sendTyping?.().catch(() => {});

  const contents = [];
  if (gate.repliedMsg?.content) {
    contents.push({
      role: 'model',
      parts: [{ text: gate.repliedMsg.content.slice(0, 1000) }],
    });
  }
  contents.push({
    role: 'user',
    parts: [{ text: cleanPrompt || 'Halo Luneth!' }],
  });

  try {
    const sys = buildServerContext ? buildSystemInstruction(message.guild, message.member) : '';
    const rawReply = await callGeminiApi(sys, contents);
    const { stickerId, stickerFirst, cleanText } = parseAiReplyParts(rawReply, message.guild);

    if (!cleanText && !stickerId) {
      await message.reply({
        content: 'Iya?',
        allowedMentions: { repliedUser: true, parse: ['users'] },
      });
      return true;
    }

    // If AI puts [STICKER:ID] first and also has text, drop the sticker first
    // like a real member reacting, then follow up with the text message.
    if (stickerId && stickerFirst && cleanText) {
      try {
        await message.reply({
          stickers: [stickerId],
          allowedMentions: { repliedUser: true, parse: [] },
        });
        await new Promise((r) => setTimeout(r, 450));
        await message.channel.send({
          content: cleanText,
          allowedMentions: { parse: ['users'] },
        });
        return true;
      } catch {
        await message.reply({
          content: cleanText,
          allowedMentions: { repliedUser: true, parse: ['users'] },
        });
        return true;
      }
    }

    const payload = {
      allowedMentions: { repliedUser: true, parse: ['users'] },
    };
    if (cleanText) payload.content = cleanText;
    if (stickerId) payload.stickers = [stickerId];

    try {
      await message.reply(payload);
    } catch (sendErr) {
      if (payload.stickers) {
        delete payload.stickers;
        if (!payload.content) payload.content = 'wkwk';
        await message.reply(payload);
      } else {
        throw sendErr;
      }
    }
    return true;
  } catch (err) {
    console.error('[AI] Gemini error:', err.message);
    const isQuota = /quota|rate|429|RESOURCE_EXHAUSTED/i.test(err.message);
    const fallback = isQuota
      ? '⏳ Kuota AI Luneth lagi penuh sebentar, coba tanya lagi beberapa saat ya!'
      : '⚠️ Maaf, Luneth AI lagi mengalami gangguan koneksi sebentar. Coba lagi nanti ya!';
    await message.reply({ content: fallback, allowedMentions: { repliedUser: true, parse: [] } }).catch(() => {});
    return true;
  }
}

function pickDailyWelcomeLimit(randomFn = Math.random) {
  const idx = Math.min(
    WELCOME_DAILY_POOL.length - 1,
    Math.max(0, Math.floor(randomFn() * WELCOME_DAILY_POOL.length))
  );
  return WELCOME_DAILY_POOL[idx];
}

async function loadWelcomeState(todayWib = wibDateStr(), randomFn = Math.random) {
  const raw = await db.getSetting(AI_WELCOME_STATE_KEY, null).catch(() => null);
  let state = null;
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (isPlainObj(parsed) && parsed.date === todayWib) {
        const limit = Number.isInteger(parsed.limit) && parsed.limit >= 0 && parsed.limit <= 3 ? parsed.limit : 1;
        const count = Number.isInteger(parsed.count) && parsed.count >= 0 ? parsed.count : 0;
        const lastGreetAt = Number.isFinite(parsed.lastGreetAt) ? parsed.lastGreetAt : 0;
        state = { date: todayWib, limit, count, lastGreetAt };
      }
    } catch {
      state = null;
    }
  }
  if (!state) {
    state = {
      date: todayWib,
      limit: pickDailyWelcomeLimit(randomFn),
      count: 0,
      lastGreetAt: 0,
    };
    await db.setSetting(AI_WELCOME_STATE_KEY, JSON.stringify(state)).catch(() => {});
  }
  return state;
}

async function saveWelcomeState(state) {
  await db.setSetting(AI_WELCOME_STATE_KEY, JSON.stringify(state));
}

function evaluateWelcomeEligibility({
  state,
  now = Date.now(),
  randomFn = Math.random,
  minGapMs = WELCOME_MIN_GAP_MS,
} = {}) {
  if (!state || state.limit <= 0) return { allowed: false, reason: 'quiet_day' };
  if (state.count >= state.limit) return { allowed: false, reason: 'daily_limit_reached' };
  if (state.lastGreetAt > 0 && now - state.lastGreetAt < minGapMs) {
    return { allowed: false, reason: 'cooldown' };
  }
  // Natural human randomness (~70% chance when eligible so it doesn't robotically greet every first joiner)
  if (randomFn() > 0.7) {
    return { allowed: false, reason: 'random_skip' };
  }
  return { allowed: true, reason: 'ok' };
}

function canBotSendInChannel(channel, guild) {
  if (!channel) return false;
  const isText = typeof channel.isTextBased === 'function'
    ? channel.isTextBased()
    : channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement;
  if (!isText) return false;
  if (isChannelDisabled(channel)) return false;
  const me = guild?.members?.me;
  if (!me || typeof channel.permissionsFor !== 'function') return true;
  const perms = channel.permissionsFor(me);
  if (!perms) return false;
  return perms.has(PermissionFlagsBits.ViewChannel) && perms.has(PermissionFlagsBits.SendMessages);
}

function resolveWelcomeChannel(guild, settings = aiSettings) {
  if (!guild?.channels?.cache) return null;
  if (settings.welcomeChannelId) {
    const explicit = guild.channels.cache.get(settings.welcomeChannelId);
    if (canBotSendInChannel(explicit, guild)) return explicit;
    return null;
  }
  if (guild.systemChannel && canBotSendInChannel(guild.systemChannel, guild)) {
    return guild.systemChannel;
  }
  const textChannels = [];
  for (const ch of guild.channels.cache.values()) {
    if (ch.type === ChannelType.GuildText && canBotSendInChannel(ch, guild)) {
      textChannels.push(ch);
    }
  }
  textChannels.sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0));
  const preferred = textChannels.find((ch) =>
    /general|chat|obrolan|lounge|welcome|selamat|main/i.test(ch.name || '')
  );
  return preferred || textChannels[0] || null;
}

async function maybeGreetNewMember(member, client, options = {}) {
  try {
    if (!member || member.user?.bot) return { greeted: false, reason: 'bot_or_empty' };
    const guild = member.guild;
    if (!guild) return { greeted: false, reason: 'no_guild' };

    await loadAiSettings();
    if (!aiSettings.enabled || !aiSettings.welcomeEnabled) {
      return { greeted: false, reason: 'disabled' };
    }
    if (!String(process.env.GEMINI_API_KEY || '').trim()) {
      return { greeted: false, reason: 'no_api_key' };
    }

    const channel = resolveWelcomeChannel(guild, aiSettings);
    if (!channel) return { greeted: false, reason: 'no_channel' };

    const now = options.now ?? Date.now();
    const todayWib = options.todayWib ?? wibDateStr(now);
    const randomFn = options.randomFn ?? Math.random;
    const state = await loadWelcomeState(todayWib, randomFn);
    const check = evaluateWelcomeEligibility({ state, now, randomFn });
    if (!check.allowed) {
      return { greeted: false, reason: check.reason };
    }

    // Reserve slot before delay so simultaneous joins don't exceed daily limit
    state.count += 1;
    state.lastGreetAt = now;
    await saveWelcomeState(state);

    const delayMs = options.delayMs ?? (6000 + Math.floor(randomFn() * 14000));
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }

    // Make sure member is still in the server after the natural delay
    const stillHere = await guild.members.fetch(member.id).catch(() => null);
    if (!stillHere) return { greeted: false, reason: 'member_left' };

    const sys = buildSystemInstruction(guild, stillHere);
    const displayName = stillHere.displayName || stillHere.user?.username || 'member baru';
    const prompt =
      `Ada member baru bernama "${displayName}" (<@${stillHere.id}>) baru saja join ke server ${guild.name}. ` +
      `Sapa dia dengan gaya santai, ramah, dan singkat (1-2 kalimat pendek saja) seperti member biasa yang lagi nongkrong di chat. ` +
      `Sebut <@${stillHere.id}> di sapaanmu. Cukup teks biasa saja (tanpa stiker, tanpa emoji HP/Windows, tanpa GIF, dan tidak usah menyuruh ke banyak channel).`;

    const rawReply = await callGeminiApi(sys, [{ role: 'user', parts: [{ text: prompt }] }]);
    const { cleanText } = parseAiReplyParts(rawReply, guild);
    const finalText = cleanText || `Eh halo <@${stillHere.id}>, selamat datang di ${guild.name}!`;

    await channel.send({
      content: finalText,
      allowedMentions: { users: [stillHere.id], roles: [], repliedUser: false },
    });
    return { greeted: true, reason: 'ok', channelId: channel.id, dailyCount: state.count, dailyLimit: state.limit };
  } catch (err) {
    console.warn('[AI] Organic welcome skipped:', err.message || err);
    return { greeted: false, reason: 'error' };
  }
}

module.exports = {
  DEFAULT_AI_SETTINGS,
  WELCOME_DAILY_POOL,
  WELCOME_MIN_GAP_MS,
  loadAiSettings,
  getAiSettings,
  saveAiSettings,
  setChannelDisabled,
  isChannelDisabled,
  shouldRespondToMessage,
  buildServerContext,
  buildSystemInstruction,
  handleAiMessage,
  parseAiReplyParts,
  pickDailyWelcomeLimit,
  loadWelcomeState,
  evaluateWelcomeEligibility,
  resolveWelcomeChannel,
  maybeGreetNewMember,
  testGeminiConnection,
  getLastAiError,
};
