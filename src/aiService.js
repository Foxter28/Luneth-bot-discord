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

const AI_SETTING_KEY = 'ai_settings';

const DEFAULT_AI_SETTINGS = {
  enabled: true,
  model: 'gemini-flash-lite-latest',
  cooldownSeconds: 8,
  ignoreEveryoneHere: true,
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
      stickersOut.push(`- ${s.name} (ID: ${s.id})`);
      if (stickersOut.length >= 25) break;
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
    '5. DILARANG memakai emoji standar/bawaan HP/Windows (seperti 😂, 😊, 🔥, 🌙, 👍, 🎉, dll.). Jika ingin berekspresi, WAJIB gunakan HANYA Custom Emote Server dari daftar di bawah (maksimal 1-2 emote per pesan, jangan spam, dan JANGAN mengarang ID), atau pakai Stiker Server dengan menulis [STICKER:ID_STIKER] di paling akhir pesan (maksimal 1 stiker, opsional).',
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
    parts.push('', '=== CUSTOM EMOTE SERVER (BOLEH DIPAKAI SECUKUPNYA) ===', ctx.emojisText);
  }
  if (ctx.stickersText) {
    parts.push('', '=== STIKER SERVER (OPSIONAL, PAKAI [STICKER:ID] DI AKHIR) ===', ctx.stickersText);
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
    let replyText = await callGeminiApi(sys, contents);

    // Parse optional [STICKER:ID] marker and validate against this guild's stickers.
    const stickerIds = [];
    replyText = replyText.replace(/\[STICKER:(\d{15,22})\]/gi, (_, sid) => {
      if (stickerIds.length < 1 && message.guild?.stickers?.cache?.has(sid)) {
        stickerIds.push(sid);
      }
      return '';
    }).trim();

    if (replyText.length > 1950) {
      replyText = replyText.slice(0, 1945) + '…';
    }
    if (!replyText && stickerIds.length === 0) {
      replyText = '🌙';
    }

    const payload = {
      allowedMentions: { repliedUser: true, parse: ['users'] },
    };
    if (replyText) payload.content = replyText;
    if (stickerIds.length) payload.stickers = stickerIds;

    try {
      await message.reply(payload);
    } catch (sendErr) {
      // Fallback: if Discord rejects the sticker, still send the text reply cleanly.
      if (payload.stickers) {
        delete payload.stickers;
        if (!payload.content) payload.content = '🌙';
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

module.exports = {
  DEFAULT_AI_SETTINGS,
  loadAiSettings,
  getAiSettings,
  saveAiSettings,
  setChannelDisabled,
  isChannelDisabled,
  shouldRespondToMessage,
  buildServerContext,
  buildSystemInstruction,
  handleAiMessage,
  testGeminiConnection,
  getLastAiError,
};
