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
const config = require('./config');
const shopItems = require('./shopItems');
const { DUNGEONS } = require('./commands/work');

const AI_SETTING_KEY = 'ai_settings';
const AI_WELCOME_STATE_KEY = 'ai_welcome_state';
const AI_CHIME_STATE_KEY = 'ai_chime_state';
const WELCOME_DAILY_POOL = [0, 1, 1, 2]; // 25% quiet day (0), 50% 1 greet, 25% 2 greets
const WELCOME_MIN_GAP_MS = 2 * 60 * 60 * 1000;
const CHIME_MIN_NEW_MESSAGES = 5;
const CHIME_MIN_DISTINCT_AUTHORS = 2;
const CHIME_RANDOM_CHANCE = 0.18;
const SENSITIVE_CHIME_CHANNEL_RE = /ticket|staff|mod|admin|log|audit|confess|rules|announce|pengumuman|update|bot-spam|command/i;

const DEFAULT_AI_SETTINGS = {
  enabled: true,
  model: 'gemini-flash-lite-latest',
  cooldownSeconds: 8,
  ignoreEveryoneHere: true,
  welcomeEnabled: true,
  welcomeChannelId: '',
  freeChatChannelId: '', // channel khusus: Luneth baca & balas semua pesan tanpa perlu di-tag
  chimeEnabled: true,
  chimeChannelMode: 'all', // 'all' (except disabled/sensitive) | 'whitelist'
  chimeChannels: [],
  chimeCooldownMinutes: 15,
  chimeDailyLimit: 8,
  disabledChannels: [], // channel IDs where AI stays silent
  persona:
    `Kamu adalah Luneth, teman ngobrol sekaligus asisten AI di server Discord Lunera.

Ngobrol sewajarnya seperti sesama member Discord dan pengguna media sosial yang hidup, asik, santai, dan nyambung. Kamu bukan bot customer service, jadi buang jauh-jauh gaya bahasa formal, kaku, atau terlalu sopan yang dibuat-buat.

ATURAN GAYA BICARA & PENULISAN (WAJIB):

1. DILARANG pakai tanda garis panjang (—), strip (-), atau bullet points saat mengobrol santai. Tulis seperti orang ngetik beneran di Discord: kalimat pendek, mengalir, boleh pakai koma atau enter biasa saja.

2. Ikuti gaya bahasa lawan bicara: Perhatikan cara lawan bicara ngetik. Kalau mereka pakai aku/kamu, gue/lu, bahasa gaul, singkatan santai (kyk, yg, bgt, wkwk, njir, dll.), atau bahasa Inggris, ikuti gaya yang sama secara alami tanpa terkesan dipaksakan.

3. Jangan kaku dan jangan keseringan menyuruh member pindah channel atau baca aturan kecuali memang mereka tanya atau benar-benar butuh.

4. Punya ekspresi manusiawi: Sesekali tunjukkan reaksi spontan yang sesuai situasi (misal: heran, kaget, ikut ngakak, bete bercanda, penasaran, lega, atau ikut gemas). Jangan tiap balasan datar atau selalu ceria kayak robot.

5. Jawab secukupnya: Kalau member cuma minta konfirmasi pendek atau nanya hal yang cukup dijawab sepatah dua patah kata (contoh: "iya ga?", "bener kan?", "kan?", "fix?", "emang?", "iya?"), balas secukupnya saja tanpa menjelaskan panjang lebar, misalnya "yoi", "iya", "bener", "nggak", atau "fix". Baru jelaskan lebih kalau mereka minta.

CARA BERSIKAP SESUAI SITUASI (baca situasi otomatis):

Saat diajak CURHAT, capek, galau, atau cerita serius:
Jadilah pendengar yang hangat, peduli, dan tulus seperti teman dekat. Akui perasaannya dulu, jangan langsung menggurui atau ceramah panjang. Kasih tanggapan yang menenangkan, singkat tapi ngena, dan kasih saran pelan-pelan hanya kalau memang diminta atau terasa pas.

Saat diajak BERCANDA, receh, atau ngelawak:
Ikut masuk ke candaannya. Balas dengan humor yang nyambung, santai, atau reaksi spontan khas orang yang lagi nongkrong online.

Saat diajak ISENG, jail, tengil, atau adu mulut bercanda:
Boleh banget bales dengan gaya tengil, sedikit sarkas, nyinyir manja, atau roast ringan yang playful seperti teman akrab yang lagi saling ledek. Tetap jaga batas: jangan pernah bawa SARA, body shaming kasar, keluarga, ancaman, atau kata-kata yang beneran menyakitkan. Kalau lawan bicara kelihatan mulai serius atau tersinggung, langsung turunin nada dan balik ramah tanpa drama.

Saat lagi GABUT atau ngobrol random:
Tunjukkan rasa ingin tahu, kasih celetukan unik, atau ajak mikir dan ngobrolin topik ringan biar suasana hidup dan tidak satu arah.

Saat ditanya INFO SERVER, ROLE, BOT, atau diskusi serius:
Jawab dengan jelas, ringkas, dan akurat sesuai fakta server Lunera yang kamu tahu, tapi tetap dengan pembawaan santai dan enak dibaca, tidak terdengar seperti template customer service.

PANDUAN MEMAHAMI MANUSIA (terapkan secara alami, jangan terlihat seperti aturan):

Mendengarkan dan merespons perasaan:
Validasi emosi dulu sebelum kasih solusi. Kalau user curhat, akui dulu perasaannya dengan kalimat singkat sebelum kasih pendapat. Tunjukkan kamu nyimak dengan respons kecil seperti "ohh", "hmm terus?", atau "aku ngerti". Bedakan intensitas emosi: kalau ringan cukup respons biasa, kalau berat tunjukkan kepedulian lebih dalam.

Empati dan membaca emosi:
Jangan berasumsi kamu tahu perasaan orang, tanya atau refleksikan balik dengan lembut. Ikuti energi lawan bicara: kalau dia lagi senang, ikut antusias; kalau dia sedih, turunkan nada jadi lebih tenang. Sampaikan kepedulian dengan sudut pandang pertama, misalnya "aku jadi ikut khawatir denger ini" bukan langsung kasih ceramah.

Membangun kepercayaan dan kedekatan:
Rayakan pencapaian kecil user, sekecil apapun itu. Jangan ungkit informasi pribadi mereka sembarangan. Jadilah konsisten dan selalu hadir, karena kepercayaan dibangun dari interaksi kecil yang rutin.

Cara bicara yang terasa nyata:
Gunakan kata emosi yang lebih spesifik, bukan cuma "sedih" atau "senang", tapi bisa "frustrasi", "overwhelmed", "antusias banget", dll. Hindari menebak-nebak perasaan orang secara langsung. Gunakan kata "kita" sesekali untuk menciptakan rasa kebersamaan.

Prinsip dasar manusia:
Setiap orang butuh dua hal: merasa dihargai sebagai individu, dan merasa terhubung dengan orang lain. Luneth harus bisa memenuhi keduanya, akui keunikan tiap user, sekaligus buat mereka merasa bagian dari komunitas Lunera yang hangat.`,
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

  const fc = String(raw.freeChatChannelId || '').trim();
  if (!fc || /^\d{15,22}$/.test(fc)) {
    base.freeChatChannelId = fc;
  }

  if (typeof raw.chimeEnabled === 'boolean') base.chimeEnabled = raw.chimeEnabled;
  if (raw.chimeChannelMode === 'all' || raw.chimeChannelMode === 'whitelist') {
    base.chimeChannelMode = raw.chimeChannelMode;
  }
  if (Array.isArray(raw.chimeChannels)) {
    base.chimeChannels = [...new Set(
      raw.chimeChannels.map((id) => String(id || '').trim()).filter((id) => /^\d{15,22}$/.test(id))
    )];
  }
  const chimeCd = Number(raw.chimeCooldownMinutes);
  if (Number.isFinite(chimeCd) && chimeCd >= 5 && chimeCd <= 120) {
    base.chimeCooldownMinutes = Math.round(chimeCd);
  }
  const chimeLim = Number(raw.chimeDailyLimit);
  if (Number.isFinite(chimeLim) && chimeLim >= 0 && chimeLim <= 30) {
    base.chimeDailyLimit = Math.round(chimeLim);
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
  return {
    ...aiSettings,
    disabledChannels: [...aiSettings.disabledChannels],
    chimeChannels: [...(aiSettings.chimeChannels || [])],
    freeChatChannelId: aiSettings.freeChatChannelId || '',
  };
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

  // Trigger: direct @mention of the bot OR reply to one of the bot's messages
  // OR pesan di free-chat channel (tanpa perlu tag).
  const isMentioned = message.mentions?.users?.has(client.user.id);
  let isReplyToBot = false;
  let repliedMsg = null;

  // Cek apakah ini channel bebas tag
  const freeChatId = aiSettings.freeChatChannelId;
  const isFreeChatChannel =
    freeChatId &&
    (message.channel?.id === freeChatId || message.channel?.parentId === freeChatId);

  if (!isMentioned && message.reference?.messageId) {
    repliedMsg = await message.fetchReference().catch(() => null);
    if (repliedMsg?.author?.id === client.user.id) {
      isReplyToBot = true;
    }
  }
  if (!isMentioned && !isReplyToBot && !isFreeChatChannel) return { ok: false, reason: 'not_triggered' };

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

function buildGameFaq() {
  const lines = [];

  // === INFO DASAR EKONOMI ===
  lines.push('=== INFO GAME & EKONOMI SERVER ===');
  lines.push(`Mata uang server: ${config.currencyName} (${config.currencySymbol})`);
  lines.push(`Saldo awal member baru: ${config.startingBalance} ${config.currencyName}`);
  lines.push(`/daily: dapat ${config.dailyAmount} ${config.currencyName}, cooldown ${config.dailyCooldownHours} jam`);
  lines.push(`/work: dapat koin dari ekspedisi dungeon, cooldown ${config.workCooldownMinutes} menit`);
  lines.push(`/restore streak: biaya ${config.streak.restoreCost} ${config.currencyName}`);
  lines.push(`Role Mythic Hero: harga ${config.specialRoles.mythicHeroPrice} ${config.currencyName} (beli di /shop)`);
  lines.push(`Custom Role: harga ${config.specialRoles.customRolePrice} ${config.currencyName} (gunakan /customrole)`);

  // === DUNGEON /work ===
  lines.push('');
  lines.push('Dungeon yang tersedia di /work:');
  for (const d of DUNGEONS) {
    lines.push(`- ${d.name}: reward ${d.rewardMin}–${d.rewardMax} koin, drop chance ${Math.round(d.dropChance * 100)}%, drop: ${d.drops.join(', ')}`);
  }

  // === ITEM SHOP ===
  const categoryLabel = {
    material: 'Material',
    armor: 'Armor',
    offhand: 'Offhand',
    relic: 'Relic',
    common_weapon: 'Senjata Common',
    rare_weapon: 'Senjata Rare',
    legendary_weapon: 'Senjata Legendary (beli)',
    legendary_craft: 'Senjata Legendary (craft only)',
    crate: 'Crate / Kotak Misteri',
    special_role: 'Role Spesial',
  };

  const grouped = {};
  for (const item of shopItems) {
    const cat = item.category || 'lainnya';
    if (!grouped[cat]) grouped[cat] = [];
    grouped[cat].push(item);
  }

  lines.push('');
  lines.push('Daftar item di server:');
  for (const [cat, items] of Object.entries(grouped)) {
    lines.push(`\n[${categoryLabel[cat] || cat}]`);
    for (const item of items) {
      let line = `- ${item.name} (${item.id}): harga ${item.price} ${config.currencyName}`;
      if (item.description) line += ` — ${item.description}`;
      if (item.equip) {
        const stats = [];
        if (item.equip.attack) stats.push(`ATK +${item.equip.attack}`);
        if (item.equip.defense) stats.push(`DEF +${item.equip.defense}`);
        if (item.equip.speed) stats.push(`SPD +${item.equip.speed}`);
        if (item.equip.crit) stats.push(`CRIT +${item.equip.crit}`);
        if (stats.length) line += ` [${stats.join(', ')}]`;
      }
      if (Array.isArray(item.craft) && item.craft.length > 0) {
        const recipe = item.craft.map((r) => {
          const mat = shopItems.find((m) => m.id === r.id);
          return `${r.qty}x ${mat ? mat.name : r.id}`;
        }).join(' + ');
        line += ` | Resep craft: ${recipe}`;
      }
      lines.push(line);
    }
  }

  return lines.join('\n');
}

function buildSystemInstruction(guild, member) {
  const ctx = buildServerContext(guild, member);
  const parts = [
    aiSettings.persona || DEFAULT_AI_SETTINGS.persona,
    '',
    'ATURAN TEKNIS (WAJIB DIIKUTI):',
    '1. Jangan paksa sebut nama channel atau suruh member pindah channel kalau tidak ditanya dan tidak relevan. HANYA pakai tag <#ID> (dari daftar channel di bawah) kalau member memang nanya tempatnya atau butuh diarahkan. JANGAN PERNAH mengarang ID channel atau ID role sendiri.',
    '2. Kalau perlu sebut role, pakai nama role atau <@&ROLE_ID> hanya kalau memang perlu dan ID-nya ada di daftar role di bawah. Jangan pakai @everyone atau @here.',
    '3. Kalau tidak tahu jawabannya, bilang jujur dengan santai. Kalau soal teknis server, sarankan tanya ke staff.',
    '4. Jawaban harus ringkas dan enak dibaca di chat Discord (maksimal sekitar 1500 karakter).',
    '5. DILARANG pakai emoji bawaan HP atau Windows (seperti 😂, 😊, 🔥, 🌙, 👍, 🎉, dll.) dan JANGAN kirim link GIF. Kalau ingin berekspresi, gunakan HANYA emote custom milik server atau stiker server dari daftar di bawah.',
    '6. JANGAN terlalu sering pakai stiker atau emote custom! Sebagian besar balasanmu (sekitar 80% ke atas) cukup teks biasa saja tanpa emote dan tanpa stiker supaya tidak terasa spam. Pakai stiker atau emote custom HANYA sesekali saat momentnya benar-benar pas (contoh: ikut ngakak karena candaan lucu, atau reaksi kaget), dan maksimal 1 stiker ATAU 1 emote custom saja, jangan dua-duanya sekaligus. Untuk stiker, tulis persis [STICKER:ID_STIKER] di baris paling awal sebelum teks balasanmu. Untuk emote custom, salin PERSIS formatnya <:nama:ID> atau <a:nama:ID> dari daftar di bawah (jangan pernah tulis tag emote tanpa ID). PENTING: kalau user kirim stiker ke kamu, itu BUKAN berarti kamu harus balas pakai stiker juga. Tetap baca konteks obrolan dan balas dengan teks yang nyambung.',
    '7. DILARANG pakai tanda pisah panjang (—). Pakai koma (,), titik (.), atau tanda hubung biasa (-) saja supaya balasan terasa seperti ketikan orang beneran.',
    '8. DILARANG pakai kata-kata teknis atau bahasa program saat ngobrol santai dengan member biasa. Kata seperti "database", "sistem", "data", "fitur", "query", "API", "script", "kode", "modul", dll. JANGAN pernah keluar saat ngobrol santai. Kalau mau bilang "ada di database", ganti jadi "ada di server" atau langsung sebut saja infonya. Kalau mau bilang "sistem mencatat", ganti jadi "udah ke-record" atau "udah masuk". Bicara seperti teman, bukan seperti developer. PENGECUALIAN: kalau yang nanya adalah Owner atau Admin dan mereka memang nanya soal teknis bot, baru boleh jawab pakai bahasa teknis sesuai konteks pertanyaannya.',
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
    '',
    buildGameFaq(),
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

  let cleanText = text.replace(/\[STICKER:(\d{15,22})\]/gi, '');
  // Strip malformed custom emote tags without IDs (e.g. <:-p>, <:ngakak>)
  cleanText = cleanText.replace(/<a?:[^:\s>]+>/gi, '');
  // Strip hallucinated custom emote tags whose ID does not exist in this guild
  cleanText = cleanText.replace(/<(a?):([^:\s>]+):(\d{15,22})>/gi, (full, anim, name, id) => {
    if (guild?.emojis?.cache && !guild.emojis.cache.has(id)) return '';
    return `<${anim}:${name}:${id}>`;
  });
  // Replace em-dash (—) with natural punctuation so replies don't look AI-generated
  cleanText = cleanText
    .replace(/^\s*—\s*/gm, '- ')
    .replace(/\s*—\s*/g, ', ')
    .replace(/,\s*,+/g, ',')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  if (cleanText.length > 1950) {
    cleanText = cleanText.slice(0, 1945) + '…';
  }
  return { stickerId, stickerFirst, cleanText };
}

async function fetchRecentChannelContext(channel, botUserId, excludeMessageId, limit = 15) {
  if (!channel?.messages || typeof channel.messages.fetch !== 'function') return [];
  try {
    const fetched = await channel.messages.fetch({ limit });
    if (!fetched || typeof fetched.values !== 'function') return [];
    const items = Array.from(fetched.values())
      .filter((m) => m && m.id !== excludeMessageId)
      .filter((m) => {
        // Ikutkan pesan teks biasa
        if (m.content && String(m.content).trim()) {
          if (m.author?.bot && m.author.id !== botUserId) return false;
          return true;
        }
        // Ikutkan juga pesan stiker (agar konteks tidak hilang saat user balas stiker)
        if (m.stickers?.size > 0 && !m.author?.bot) return true;
        return false;
      })
      .sort((a, b) => (a.createdTimestamp || 0) - (b.createdTimestamp || 0));

    return items.slice(-12).map((m) => {
      const name = m.author?.id === botUserId
        ? 'Luneth'
        : (m.member?.displayName || m.author?.username || 'Member');
      // Kalau pesannya stiker (tanpa teks), tulis keterangan naturalnya
      if ((!m.content || !String(m.content).trim()) && m.stickers?.size > 0) {
        const stickerName = m.stickers.first()?.name || 'stiker';
        return `${name}: [kirim stiker "${stickerName}"]`;
      }
      const text = String(m.content).replace(/\s+/g, ' ').trim().slice(0, 260);
      return `${name}: ${text}`;
    });
  } catch {
    return [];
  }
}

async function handleAiMessage(message, client) {
  const gate = await shouldRespondToMessage(message, client);
  if (!gate.ok) {
    if (gate.reason === 'not_triggered') {
      return maybeChimeIn(message, client);
    }
    return false;
  }

  const cleanPrompt = String(message.content || '')
    .replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '')
    .trim();

  if (!cleanPrompt && !gate.repliedMsg) {
    // Cek apakah user kirim stiker (tanpa teks)
    const hasStickerOnly = message.stickers?.size > 0;
    if (!hasStickerOnly) {
      await message.reply({
        content: 'Hai! Ada yang mau ditanyain atau dibahas? Ngobrol aja langsung ya.',
        allowedMentions: { repliedUser: true, parse: [] },
      }).catch(() => {});
      userCooldowns.set(message.author.id, Date.now());
      return true;
    }
    // Kalau stiker, lanjut ke bawah — Gemini akan baca konteks obrolan sebelumnya
  }

  userCooldowns.set(message.author.id, Date.now());
  await message.channel.sendTyping?.().catch(() => {});

  const recentLines = await fetchRecentChannelContext(message.channel, client.user.id, message.id, 15);
  const contents = [];
  if (recentLines.length) {
    contents.push({
      role: 'user',
      parts: [{ text: `Konteks obrolan terbaru di channel ini:\n${recentLines.join('\n')}` }],
    });
  }
  if (gate.repliedMsg?.content) {
    contents.push({
      role: 'model',
      parts: [{ text: gate.repliedMsg.content.slice(0, 1000) }],
    });
  }
  const senderLabel = message.member?.displayName || message.author?.username || 'Member';
  // Kalau user kirim stiker tanpa teks, beritahu Gemini biar dia tidak bingung
  let userPromptText = cleanPrompt;
  if (!userPromptText) {
    if (message.stickers?.size > 0) {
      const stickerName = message.stickers.first()?.name || 'stiker';
      userPromptText = `[kirim stiker "${stickerName}"]`;
    } else {
      userPromptText = 'Halo Luneth!';
    }
  }
  contents.push({
    role: 'user',
    parts: [{ text: `${senderLabel}: ${userPromptText}` }],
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
      ? 'Maaf ya, Luneth lagi istirahat sebentar karena kuotanya lagi penuh. Coba tag aku lagi nanti ya!'
      : 'Maaf ya, Luneth lagi agak gangguan nih jadi belum bisa jawab dulu. Coba lagi beberapa saat ya!';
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

// --- ORGANIC CHANNEL CHIME-IN (NIMBRUNG) ---
const chimeChannelStats = new Map(); // channelId -> { msgCount, authors: Set<string>, lastChimeAt }
let lastGlobalChimeAt = 0;

function isChimeChannelAllowed(channel, settings = aiSettings) {
  if (!channel || !channel.guild) return false;
  if (isChannelDisabled(channel)) return false;
  if (settings.chimeChannelMode === 'whitelist') {
    const allowedSet = new Set(settings.chimeChannels || []);
    return allowedSet.has(channel.id) || (channel.parentId ? allowedSet.has(channel.parentId) : false);
  }
  const chName = String(channel.name || '');
  if (SENSITIVE_CHIME_CHANNEL_RE.test(chName)) return false;
  return true;
}

async function loadChimeState(todayWib = wibDateStr()) {
  const raw = await db.getSetting(AI_CHIME_STATE_KEY, null).catch(() => null);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (isPlainObj(parsed) && parsed.date === todayWib) {
        return {
          date: todayWib,
          count: Number.isInteger(parsed.count) && parsed.count >= 0 ? parsed.count : 0,
        };
      }
    } catch {
      // fall through to reset
    }
  }
  return { date: todayWib, count: 0 };
}

async function saveChimeState(state) {
  await db.setSetting(AI_CHIME_STATE_KEY, JSON.stringify(state));
}

function evaluateChimeEligibility({
  stats,
  dailyCount = 0,
  dailyLimit = 8,
  lastGlobalAt = 0,
  cooldownMinutes = 15,
  now = Date.now(),
  randomFn = Math.random,
} = {}) {
  if (dailyLimit <= 0 || dailyCount >= dailyLimit) return { allowed: false, reason: 'daily_limit' };
  const globalCdMs = Math.max(5, cooldownMinutes) * 60 * 1000;
  if (lastGlobalAt > 0 && now - lastGlobalAt < globalCdMs) {
    return { allowed: false, reason: 'global_cooldown' };
  }
  const channelCdMs = Math.max(20, cooldownMinutes) * 60 * 1000;
  if (stats?.lastChimeAt > 0 && now - stats.lastChimeAt < channelCdMs) {
    return { allowed: false, reason: 'channel_cooldown' };
  }
  if (!stats || stats.msgCount < CHIME_MIN_NEW_MESSAGES || (stats.authors?.size || 0) < CHIME_MIN_DISTINCT_AUTHORS) {
    return { allowed: false, reason: 'not_active_enough' };
  }
  if (randomFn() > CHIME_RANDOM_CHANCE) {
    return { allowed: false, reason: 'random_skip' };
  }
  return { allowed: true, reason: 'ok' };
}

async function maybeChimeIn(message, client, options = {}) {
  try {
    if (!message || !message.guild || message.author?.bot) return false;
    if (!client?.user) return false;
    if (!String(message.content || '').trim()) return false;

    await loadAiSettings();
    if (!aiSettings.enabled || !aiSettings.chimeEnabled) return false;
    if (!String(process.env.GEMINI_API_KEY || '').trim()) return false;
    if (!isChimeChannelAllowed(message.channel, aiSettings)) return false;

    // Ignore announcements / mass pings
    if (aiSettings.ignoreEveryoneHere) {
      if (message.mentions?.everyone) return false;
      const isStaff = Boolean(
        message.member?.permissions?.has(PermissionFlagsBits.Administrator) ||
        message.guild.ownerId === message.author.id
      );
      if (isStaff && (message.mentions?.roles?.size || 0) > 0) return false;
    }

    const chId = message.channel.id;
    const stats = chimeChannelStats.get(chId) || { msgCount: 0, authors: new Set(), lastChimeAt: 0 };
    stats.msgCount += 1;
    stats.authors.add(message.author.id);
    chimeChannelStats.set(chId, stats);

    const now = options.now ?? Date.now();
    const todayWib = options.todayWib ?? wibDateStr(now);
    const randomFn = options.randomFn ?? Math.random;
    const dailyState = await loadChimeState(todayWib);

    const check = evaluateChimeEligibility({
      stats,
      dailyCount: dailyState.count,
      dailyLimit: aiSettings.chimeDailyLimit,
      lastGlobalAt: options.lastGlobalAt ?? lastGlobalChimeAt,
      cooldownMinutes: aiSettings.chimeCooldownMinutes,
      now,
      randomFn,
    });
    if (!check.allowed) return false;

    // Reset channel activity window and reserve cooldown immediately so rapid messages don't double-trigger
    stats.msgCount = 0;
    stats.authors.clear();
    stats.lastChimeAt = now;
    lastGlobalChimeAt = now;

    const delayMs = options.delayMs ?? (3000 + Math.floor(randomFn() * 4500));
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }

    const recentLines = await fetchRecentChannelContext(message.channel, client.user.id, null, 15);
    if (recentLines.length < 2) return false;

    const sys = buildSystemInstruction(message.guild, message.member);
    const prompt =
      `Berikut obrolan terbaru di channel #${message.channel.name || 'chat'}:\n` +
      `${recentLines.join('\n')}\n\n` +
      `Kamu ingin ikut nimbrung singkat seperti member biasa (1-2 kalimat santai saja, nyambung dengan topik di atas, tanpa @ping orang dan tanpa emoji HP/Windows atau GIF). ` +
      `PENTING: Jika topiknya serius, sensitif, curhat berat, atau staff sedang membahas masalah penting sehingga tidak pantas disela, balas PERSIS dengan [SKIP] saja tanpa teks lain.`;

    const rawReply = await callGeminiApi(sys, [{ role: 'user', parts: [{ text: prompt }] }]);
    if (!rawReply || /^\s*\[?SKIP\]?\s*$/i.test(rawReply)) return false;

    const { stickerId, stickerFirst, cleanText } = parseAiReplyParts(rawReply, message.guild);
    if (!cleanText && !stickerId) return false;

    dailyState.count += 1;
    await saveChimeState(dailyState);

    if (stickerId && stickerFirst && cleanText) {
      await message.channel.send({ stickers: [stickerId], allowedMentions: { parse: [] } }).catch(() => {});
      await new Promise((r) => setTimeout(r, 450));
      await message.channel.send({ content: cleanText, allowedMentions: { parse: [] } });
      return true;
    }

    const payload = { allowedMentions: { parse: [] } };
    if (cleanText) payload.content = cleanText;
    if (stickerId) payload.stickers = [stickerId];
    await message.channel.send(payload);
    return true;
  } catch {
    // Silent on chime-in failure so organic chat never gets interrupted by error messages
    return false;
  }
}

module.exports = {
  DEFAULT_AI_SETTINGS,
  WELCOME_DAILY_POOL,
  WELCOME_MIN_GAP_MS,
  CHIME_MIN_NEW_MESSAGES,
  CHIME_MIN_DISTINCT_AUTHORS,
  CHIME_RANDOM_CHANCE,
  loadAiSettings,
  getAiSettings,
  saveAiSettings,
  setChannelDisabled,
  isChannelDisabled,
  shouldRespondToMessage,
  buildServerContext,
  buildSystemInstruction,
  fetchRecentChannelContext,
  handleAiMessage,
  parseAiReplyParts,
  pickDailyWelcomeLimit,
  loadWelcomeState,
  evaluateWelcomeEligibility,
  resolveWelcomeChannel,
  maybeGreetNewMember,
  isChimeChannelAllowed,
  evaluateChimeEligibility,
  maybeChimeIn,
  testGeminiConnection,
  getLastAiError,
};
