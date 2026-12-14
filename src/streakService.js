/**
 * Streak service — calendar-day streak with WIB (Asia/Jakarta, UTC+7) dates.
 *
 * - Every chat message in ANY channel calls heartbeatIfActive(userId, guildId):
 *     * reads the user's row straight from the database (never an in-memory cache)
 *     * today = WIB calendar date (YYYY-MM-DD)
 *     * last_chat_date == today        -> already active, no-op (no double count)
 *     * last_chat_date == yesterday    -> streak +1, longest updated, written now
 *     * older / never                  -> streak resets to 1, written now
 *   Every qualifying write is real-time (awaited before returning).
 * - sendStreakMessage() posts to the guild's configured streak channel:
 *     "🔥 [Username] streak-nya sekarang: X hari!"
 * - sendReminder() is invoked by node-cron at 12:00 & 18:00 Asia/Jakarta (see index.js).
 * - No interval maintenance: a missed day is detected lazily on the next chat
 *   (the date math is stateless), so there is nothing periodic to lose on restart.
 */
const path = require('path');
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const STREAK_IMAGE = path.join(__dirname, '..', 'public', 'asset', 'streak.png');
const { tSync: T } = require('./i18n');

// ---------------------------------------------------------------------------
// WIB helpers — single source of truth for "what day is it" (00:00 WIB)
// ---------------------------------------------------------------------------
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function wibDateStr(ts = Date.now()) {
  return new Date(ts + WIB_OFFSET_MS).toISOString().slice(0, 10);
}

// Calendar-day difference in WIB: 0 = same day, 1 = yesterday, 2+ = missed days.
function dayDiffWIB(fromDateStr, toTs = Date.now()) {
  const from = new Date(fromDateStr + 'T00:00:00+07:00').getTime();
  const to = new Date(wibDateStr(toTs) + 'T00:00:00+07:00').getTime();
  return Math.round((to - from) / DAY_MS);
}

/** Yesterday's WIB date string (YYYY-MM-DD). */
function yesterdayWIB(ts = Date.now()) {
  return wibDateStr(ts - DAY_MS);
}



// ---------------------------------------------------------------------------
// Milestone roles (kept for /register, /set, /restore)
// ---------------------------------------------------------------------------

// Roles a member currently holds from the milestone list
function heldMilestoneRoles(member, config) {
  const out = [];
  for (const m of config.streak.milestoneRoles) {
    if (member.roles.cache.has(m.roleId)) out.push(m);
  }
  return out;
}

// Highest reached milestone <= current streak
function milestoneForStreak(streak, config) {
  let best = null;
  for (const m of config.streak.milestoneRoles) {
    if (streak >= m.days && (!best || m.days > best.days)) best = m;
  }
  return best;
}

async function stripAllMilestoneRoles(member, config) {
  const toRemove = heldMilestoneRoles(member, config);
  if (toRemove.length === 0) return;
  try {
    await member.roles.remove(toRemove.map((m) => m.roleId), 'Streak expired');
  } catch (err) {
    console.error(`⚠️ Streak: failed to remove roles from ${member.id}:`, err.message);
  }
}

// milestoneRoles are cumulative: at streak 7 the member also keeps the 3-day
// role, so reminders (`reminderRoleIds`) still reach them.
async function syncMilestoneRoles(member, streak, config) {
  const best = milestoneForStreak(streak, config);
  const toAdd = config.streak.milestoneRoles.filter(
    (m) => best && streak >= m.days && !member.roles.cache.has(m.roleId)
  );
  const toRemove = config.streak.milestoneRoles.filter(
    (m) => !best || streak < m.days
  );
  try {
    if (toAdd.length) await member.roles.add(toAdd.map((m) => m.roleId), 'Streak milestone');
    if (toRemove.length) await member.roles.remove(toRemove.map((m) => m.roleId), 'Streak rollback');
  } catch (err) {
    console.error(`⚠️ Streak: failed to sync roles for ${member.id}:`, err.message);
  }
}

// ---------------------------------------------------------------------------
// Reminder channel
// ---------------------------------------------------------------------------

// Returns [channel|null] for a guild's configured streak/reminder channel.
async function getReminderChannel(client, guildId) {
  const { getStreakSetting } = require('./database');
  const raw = await getStreakSetting(`reminder_channel:${guildId}`);
  if (!raw) return null;
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return null;
  return guild.channels.cache.get(raw) || null;
}

// "🔥 <@user> streak-nya sekarang: X hari!" — sent to the streak channel,
// not the channel where the user chatted. At most once per user per WIB day.
async function sendStreakMessage(client, guildId, userId, streak) {
  const channel = await getReminderChannel(client, guildId);
  if (!channel) return false;
  try {
    await channel.send(T(userId, 'streak.increased', { user: userId, n: streak }));
    return true;
  } catch (err) {
    console.error(`⚠️ Streak message failed in guild ${guildId}:`, err.message);
    return false;
  }
}

// One-off "restore streak" button attached to expiry/frozen-pending notices.
// Clicking it routes to restore.js handleComponent via the InteractionCreate router.
function buildRestoreRow(userId) {
  const config = require('./config');
  const { fmtNum } = require('./i18n');
  const cost = config.streak?.restoreCost || 5000;
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('streak_restore_btn')
      .setLabel(T(userId, 'restore.btnLabel', { cost: fmtNum(userId, cost), coin: config.currencyName }))
      .setStyle(ButtonStyle.Success)
      .setEmoji('🔥')
  );
}

// ---------------------------------------------------------------------------
// Core: called on every chat message
// ---------------------------------------------------------------------------

/**
 * Processes a chat event for a user (in any channel). Reads the user from the
 * database, applies WIB-date logic, and writes real-time.
 *
 * Returns `{ counted, streak, shouldNotify, row }`:
 *  - counted: true when this message advanced the streak (or started a new one)
 *  - streak:  the current streak after the update
 *  - shouldNotify: true when the streak channel should be told (1x/day)
 *  - row:     the fresh DB row (null if the user isn't registered)
 */
async function heartbeatIfActive(userId, guildId) {
  const { getStreakUser, upsertStreak } = require('./database');
  const today = wibDateStr();
  const row = await getStreakUser(userId);

  // Auto-register on first chat in any channel
  if (!row) {
    const fresh = await upsertStreak(userId, guildId, 1, today);
    return { counted: true, streak: fresh.current_streak, shouldNotify: true, row: fresh };
  }

  // Pending activation (e.g. from /set streak)
  if (!row.last_chat_date) {
    if (!row.frozen && row.current_streak > 0) {
      const fresh = await upsertStreak(userId, guildId || row.guildId, row.current_streak, today);
      return { counted: true, streak: fresh.current_streak, shouldNotify: true, row: fresh };
    }
    const fresh = await upsertStreak(userId, guildId || row.guildId, 1, today);
    return { counted: true, streak: fresh.current_streak, shouldNotify: true, row: fresh };
  }

  if (row.frozen) {
    // Frozen = streak hangus tapi masih bisa ditebus dengan /restore streak.
    // Chat biasa TIDAK menghanguskan nilainya — recovery tetap mungkin sampai
    // record dihapus oleh cleanup. Beri tahu user di streak channel (1x/hari).
    return { counted: false, streak: row.current_streak, shouldNotify: false, frozenPending: true, row };
  }

  const diff = dayDiffWIB(row.last_chat_date, Date.now());

  // Already active today — no change, never double count.
  if (diff <= 0) {
    return { counted: false, streak: row.current_streak, shouldNotify: false, row };
  }

  // Missed one+ days -> freeze streak so user can restore it with /restore streak!
  if (diff > 1 && row.current_streak > 0) {
    const { freezeStreak } = require('./database');
    await freezeStreak(userId);
    row.frozen = 1;
    return {
      counted: false,
      streak: row.current_streak,
      shouldNotify: true,
      expired: true,
      row,
    };
  }

  // Chat yesterday -> streak +1.
  const nextStreak = row.current_streak + 1;
  const fresh = await upsertStreak(userId, guildId || row.guildId, nextStreak, today);

  return {
    counted: true,
    streak: fresh.current_streak,
    shouldNotify: true,
    row: fresh,
  };
}

// ---------------------------------------------------------------------------
// Reminder (node-cron at 12:00 & 18:00 Asia/Jakarta)
// ---------------------------------------------------------------------------

/**
 * Sends the streak reminder to every configured guild's streak channel:
 * reminds users who haven't chatted today (last_chat_date != today WIB) and
 * tags the configured reminder role(s).
 */
async function sendReminder(client, config) {
  const { getAllStreakUsers } = require('./database');
  const users = await getAllStreakUsers();
  const today = wibDateStr();

  // Group "not chatted today" users by guild — the reminder role is what
  // catches eyeballs; only guilds with pending users get the reminder.
  const byGuild = new Map();
  for (const row of users) {
    if (!row.guildId) continue;
    if (row.last_chat_date === today) continue; // already chatted today
    const list = byGuild.get(row.guildId) || [];
    list.push(row);
    byGuild.set(row.guildId, list);
  }

  const roleMention = (config.streak.reminderRoleIds || [])
    .map((id) => `<@&${id}>`)
    .join(' ');

  for (const [guildId] of byGuild) {
    const channel = await getReminderChannel(client, guildId);
    if (!channel) continue; // not configured -> don't spam random channels

    const text = T('system', 'streak.reminder', { mention: roleMention });

    try {
      await channel.send({
        embeds: [
          new EmbedBuilder()
            .setColor(0xfa621a)
            .setTitle('🔥 LUNETH STREAK REMINDER')
            .setDescription(text)
            .setThumbnail('attachment://streak.png')
            .setFooter({ text: 'Kirim pesan di channel mana saja hari ini untuk mempertahankan streak!' }),
        ],
        files: [{ attachment: STREAK_IMAGE, name: 'streak.png' }],
      });
    } catch (err) {
      console.error(`⚠️ Streak reminder failed in guild ${guildId}:`, err.message);
    }
  }
}

module.exports = {
  heartbeatIfActive,
  sendStreakMessage,
  sendReminder,
  buildRestoreRow,
  syncMilestoneRoles,
  stripAllMilestoneRoles,
  getReminderChannel,
  wibDateStr,
  yesterdayWIB,
  dayDiffWIB,
};
