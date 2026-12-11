const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

// ---------------------------------------------------------------------------
// Choose storage backend:
//   - If TURSO_DATABASE_URL is set (e.g. on Render), use Turso cloud SQLite.
//   - Otherwise fall back to the local file (economy.db) — dev/local behavior.
//
// This keeps the bot runnable locally without any cloud setup, while letting it
// store data durably in the cloud (surviving deploys/restarts) when deployed.
// ---------------------------------------------------------------------------
const DB_PATH = process.env.STREAK_DB_PATH || path.join(__dirname, '..', 'data', 'economy.db');
const TURSO_URL = process.env.TURSO_DATABASE_URL;
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN;

let isTurso = false;
let libsql = null; // Turso client
let nodeDb = null; // node:sqlite DatabaseSync (file mode)

if (TURSO_URL) {
  isTurso = true;
  if (!TURSO_TOKEN) {
    console.warn('⚠️ TURSO_DATABASE_URL is set but TURSO_AUTH_TOKEN is missing — connection may fail for cloud DBs.');
  }
  const { createClient } = require('@libsql/client');
  libsql = createClient({ url: TURSO_URL, authToken: TURSO_TOKEN });
  console.log(`✅ Using Turso cloud database (${TURSO_URL}).`);
} else {
  const fs = require('fs');
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  nodeDb = new DatabaseSync(DB_PATH);
  // SQLite concurrency setup (only relevant to the file backend).
  // node:sqlite's DatabaseSync has no built-in busy-wait, so overlapping writes
  // on the single shared connection can throw "database is locked". We mitigate
  // with WAL + busy timeout + a serialization queue (see dbQueue below).
  nodeDb.exec('PRAGMA journal_mode = WAL;');
  nodeDb.exec('PRAGMA busy_timeout = 5000;');
  nodeDb.exec('PRAGMA synchronous = NORMAL;');
  console.log('✅ Using local SQLite database (economy.db). Set TURSO_DATABASE_URL to use Turso cloud instead.');
  // Render's filesystem is ephemeral: the local DB is wiped on every deploy/restart.
  // If we're on Render without Turso configured, the bot silently loses all data —
  // warn loudly so it's impossible to miss.
  if (process.env.RENDER) {
    console.warn(
      '⚠️⚠️  WARNING: Running on Render WITHOUT Turso! The local SQLite file is EPHEMERAL and ' +
      'will be WIPED on every deploy/restart. Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN ' +
      'in the Render service environment to persist data.'
    );
  }
}

// ---------------------------------------------------------------------------
// Uniform async DB helpers. They return values with the SAME shape as
// node:sqlite, so the internal functions below work in both modes.
// ---------------------------------------------------------------------------

// Run one or more SQL statements (DDL / multi-statement).
async function dbExec(sql) {
  if (isTurso) {
    await libsql.executeMultiple(sql);
  } else {
    nodeDb.exec(sql);
  }
}

// Run a write statement. Returns { changes, lastInsertRowid }.
async function dbRun(sql, ...params) {
  if (isTurso) {
    const r = await libsql.execute({ sql, args: params });
    return {
      changes: Number(r.rowsAffected),
      lastInsertRowid: r.lastInsertRowid == null ? undefined : Number(r.lastInsertRowid),
    };
  }
  return nodeDb.prepare(sql).run(...params);
}

// Return a single row (object) or null.
async function dbGet(sql, ...params) {
  if (isTurso) {
    const r = await libsql.execute({ sql, args: params });
    return r.rows[0] || null;
  }
  return nodeDb.prepare(sql).get(...params);
}

// Return an array of rows.
async function dbAll(sql, ...params) {
  if (isTurso) {
    const r = await libsql.execute({ sql, args: params });
    return r.rows;
  }
  return nodeDb.prepare(sql).all(...params);
}

// ---------------------------------------------------------------------------
// Schema & migrations (idempotent; safe to run on every boot)
// ---------------------------------------------------------------------------
async function ensureSchema() {
  await dbExec(`
    CREATE TABLE IF NOT EXISTS users (
      userId TEXT PRIMARY KEY,
      balance INTEGER NOT NULL DEFAULT 0,
      lastDaily INTEGER NOT NULL DEFAULT 0,
      lastWork INTEGER NOT NULL DEFAULT 0,
      dailyStreak INTEGER NOT NULL DEFAULT 0,
      lastDailyDate TEXT,
      weapon TEXT,
      armor TEXT,
      offhand TEXT,
      lastBattle INTEGER NOT NULL DEFAULT 0,
      battleWins INTEGER NOT NULL DEFAULT 0,
      stamina INTEGER NOT NULL DEFAULT 60,
      lastMine INTEGER NOT NULL DEFAULT 0,
      questProgress INTEGER NOT NULL DEFAULT 0,
      questGoal INTEGER NOT NULL DEFAULT 0,
      questClaimed TEXT,
      lastQuestReset INTEGER NOT NULL DEFAULT 0,
      level INTEGER NOT NULL DEFAULT 1,
      xp INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS inventory (
      userId TEXT NOT NULL,
      itemId TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (userId, itemId)
    );

    CREATE TABLE IF NOT EXISTS guild_prefixes (
      guildId TEXT PRIMARY KEY,
      prefix TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_roles (
      userId TEXT NOT NULL,
      guildId TEXT NOT NULL,
      roleId TEXT NOT NULL,
      roleName TEXT NOT NULL,
      roleColor TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      PRIMARY KEY (userId, guildId)
    );

    CREATE TABLE IF NOT EXISTS global_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS streak_registered (
      userId TEXT PRIMARY KEY,
      guildId TEXT,
      current_streak INTEGER NOT NULL DEFAULT 0,
      longest_streak INTEGER NOT NULL DEFAULT 0,
      last_chat_date TEXT,
      frozen INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS streak_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- ── Lunethle (daily word puzzle) ──────────────────────────────────────
    -- One persisted answer per WIB calendar date (never regenerated).
    CREATE TABLE IF NOT EXISTS wordle_puzzles (
      date TEXT PRIMARY KEY,
      word TEXT NOT NULL
    );

    -- One game per user per date (PK enforces it at the DB level).
    CREATE TABLE IF NOT EXISTS wordle_games (
      userId TEXT NOT NULL,
      date TEXT NOT NULL,
      guesses TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'playing',
      reward INTEGER NOT NULL DEFAULT 0,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      PRIMARY KEY (userId, date)
    );

    CREATE TABLE IF NOT EXISTS wordle_stats (
      userId TEXT PRIMARY KEY,
      games INTEGER NOT NULL DEFAULT 0,
      wins INTEGER NOT NULL DEFAULT 0,
      losses INTEGER NOT NULL DEFAULT 0,
      total_guesses INTEGER NOT NULL DEFAULT 0,
      current_streak INTEGER NOT NULL DEFAULT 0,
      best_streak INTEGER NOT NULL DEFAULT 0,
      last_played_date TEXT,
      last_won_date TEXT,
      coins_earned INTEGER NOT NULL DEFAULT 0
    );

    -- Weekly salary ledger; PK (period, userId) makes duplicate payment impossible.
    CREATE TABLE IF NOT EXISTS wordle_salary (
      period TEXT NOT NULL,
      userId TEXT NOT NULL,
      rank INTEGER NOT NULL,
      amount INTEGER NOT NULL,
      status TEXT NOT NULL,
      paid_at INTEGER,
      PRIMARY KEY (period, userId)
    );

    -- Per-user language preference (i18n).
    CREATE TABLE IF NOT EXISTS user_settings (
      userId TEXT PRIMARY KEY,
      lang TEXT NOT NULL DEFAULT 'en'
    );

    -- ── Claim rewards ─────────────────────────────────────────────────────
    -- One row per reward announcement posted by an admin. expiresAt NULL = never.
    CREATE TABLE IF NOT EXISTS rewards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guildId TEXT NOT NULL,
      channelId TEXT NOT NULL,
      messageId TEXT,
      amount INTEGER NOT NULL,
      note TEXT,
      expiresAt INTEGER,
      createdBy TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      cancelled INTEGER NOT NULL DEFAULT 0
    );

    -- PK (rewardId, userId) makes a double claim impossible at the DB level.
    CREATE TABLE IF NOT EXISTS reward_claims (
      rewardId INTEGER NOT NULL,
      userId TEXT NOT NULL,
      claimedAt INTEGER NOT NULL,
      PRIMARY KEY (rewardId, userId)
    );
  `);

  await dbExec('CREATE INDEX IF NOT EXISTS idx_wordle_stats_streak ON wordle_stats (current_streak DESC, best_streak DESC, wins DESC);');
  await dbExec('CREATE INDEX IF NOT EXISTS idx_wordle_games_date ON wordle_games (date);');

  // Guarded column migrations (only act when a column is missing). Harmless on
  // a freshly created table; needed if a pre-existing file database is opened.
  const userCols = (await dbAll("SELECT name FROM pragma_table_info('users')")).map((r) => r.name);

  // Rewards table gained `cancelled` after its first release; add it for old DBs.
  const rewardCols = (await dbAll("SELECT name FROM pragma_table_info('rewards')")).map((r) => r.name);
  if (!rewardCols.includes('cancelled')) {
    await dbExec('ALTER TABLE rewards ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0;');
  }

  const addIfMissing = (col, ddl) => {
    if (!userCols.includes(col)) {
      return dbExec(`ALTER TABLE users ADD COLUMN ${ddl};`);
    }
    return Promise.resolve();
  };

  await addIfMissing('dailyStreak', 'dailyStreak INTEGER NOT NULL DEFAULT 0');
  await addIfMissing('lastDailyDate', 'lastDailyDate TEXT');
  await addIfMissing('weapon', 'weapon TEXT');
  await addIfMissing('armor', 'armor TEXT');
  await addIfMissing('offhand', 'offhand TEXT');
  await addIfMissing('lastBattle', 'lastBattle INTEGER NOT NULL DEFAULT 0');
  await addIfMissing('battleWins', 'battleWins INTEGER NOT NULL DEFAULT 0');
  await addIfMissing('stamina', 'stamina INTEGER NOT NULL DEFAULT 60');
  await addIfMissing('lastMine', 'lastMine INTEGER NOT NULL DEFAULT 0');
  await addIfMissing('questProgress', 'questProgress INTEGER NOT NULL DEFAULT 0');
  await addIfMissing('questGoal', 'questGoal INTEGER NOT NULL DEFAULT 0');
  await addIfMissing('questClaimed', 'questClaimed TEXT');
  await addIfMissing('lastQuestReset', 'lastQuestReset INTEGER NOT NULL DEFAULT 0');
  await addIfMissing('level', 'level INTEGER NOT NULL DEFAULT 1');
  await addIfMissing('xp', 'xp INTEGER NOT NULL DEFAULT 0');

  const streakCols = (await dbAll("SELECT name FROM pragma_table_info('streak_registered')")).map((r) => r.name);
  const legacyMigrated = await dbGet("SELECT value FROM streak_settings WHERE key = 'legacy_streak_migrated'");
  // One-time backfill from legacy columns, guarded by a flag. MUST NOT re-run on
  // later boots: INSERT OR REPLACE from the new code leaves the legacy columns at
  // their defaults (0/NULL), so a re-run would wipe freshly written streaks back
  // to 0 and set last_chat_date to 1970-01-01 — looking exactly like a reset on
  // every restart. Only legacy rows with a real streak value are migrated.
  const hasLegacyCols = streakCols.includes('streak') && streakCols.includes('lastHeartbeat');
  if (!legacyMigrated && hasLegacyCols) {
    const legacyRows = await dbAll('SELECT userId, streak, lastHeartbeat, guildId, frozen FROM streak_registered WHERE streak > 0');
    for (const row of legacyRows) {
      const wibDate = new Date(row.lastHeartbeat + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
      await dbRun(
        'UPDATE streak_registered SET current_streak = ?, longest_streak = ?, last_chat_date = ?, guildId = ?, frozen = ? WHERE userId = ?',
        row.streak, row.streak, wibDate, row.guildId, row.frozen, row.userId
      );
    }
    await dbRun("INSERT OR REPLACE INTO streak_settings (key, value) VALUES ('legacy_streak_migrated', '1')");
    console.log(`✅ Streak migration: backfilled ${legacyRows.length} legacy streak rows to WIB-date format.`);
  }

  // Startup sanity check: log how many registered streak users were loaded so
  // a silent wipe (ephemeral storage on deploy) is immediately visible in logs.
  try {
    const { c } = await dbGet('SELECT COUNT(*) AS c FROM streak_registered');
    console.log(`✅ Loaded ${c} registered streak user(s) from database.`);
  } catch (err) {
    console.error('⚠️ Could not count streak users at startup:', err.message);
  }
}

// Kick off schema creation. Every dbQueue operation awaits this, so no query
// runs before the tables exist (important in async Turso mode).
const initReady = ensureSchema().catch((err) => {
  console.error('❌ Database initialization failed:', err.message);
  throw err;
});

// ---------------------------------------------------------------------------
// Serialization queue
// ---------------------------------------------------------------------------
// Serialize all DB access so operations never overlap on the connection.
// In file mode this prevents "database is locked"; in Turso mode it keeps the
// single client's reads/writes ordered. Also waits for schema init first.
let dbChain = Promise.resolve();
function dbQueue(fn) {
  // IMPORTANT: capture the OLD chain eagerly. If we read `dbChain` inside the
  // deferred callback instead, it would already point to `next.catch(...)`
  // (set below), creating a self-reference that deadlocks the queue.
  const prev = dbChain;
  const next = initReady.then(() => prev.then(fn, fn));
  dbChain = next.catch(() => {});
  return next;
}

// ---------------------------------------------------------------------------
// Automatic migration from the old economy.json (if present & not yet migrated)
// ---------------------------------------------------------------------------
async function migrateFromJsonIfNeeded() {
  const fs = require('fs');
  const oldPath = path.join(__dirname, '..', 'economy.json');
  if (!fs.existsSync(oldPath)) return;

  const countRow = await dbGet('SELECT COUNT(*) AS c FROM users');
  if (countRow.c > 0) return; // already has data, don't migrate again

  try {
    const raw = JSON.parse(fs.readFileSync(oldPath, 'utf-8'));
    for (const [userId, u] of Object.entries(raw.users || {})) {
      await dbRun(
        'INSERT OR REPLACE INTO users (userId, balance, lastDaily, lastWork) VALUES (?, ?, ?, ?)',
        userId,
        u.balance || 0,
        u.lastDaily || 0,
        u.lastWork || 0
      );
    }
    for (const [userId, items] of Object.entries(raw.inventory || {})) {
      for (const [itemId, qty] of Object.entries(items)) {
        await dbRun('INSERT OR REPLACE INTO inventory (userId, itemId, quantity) VALUES (?, ?, ?)', userId, itemId, qty);
      }
    }
    for (const [guildId, prefix] of Object.entries(raw.guildPrefixes || {})) {
      await dbRun('INSERT OR REPLACE INTO guild_prefixes (guildId, prefix) VALUES (?, ?)', guildId, prefix);
    }
    console.log('✅ Successfully migrated data from economy.json.');
  } catch (err) {
    console.error('⚠️ Failed to migrate economy.json:', err.message);
  }
}
initReady.then(() => migrateFromJsonIfNeeded());

// ---------------------------------------------------------------------------
// User / balance helpers
// ---------------------------------------------------------------------------
async function getUser(userId) {
  let row = await dbGet('SELECT * FROM users WHERE userId = ?', userId);
  if (!row) {
    const now = Date.now();
    await dbRun(
      'INSERT INTO users (userId, balance, lastDaily, lastWork, dailyStreak, lastDailyDate, weapon, armor, offhand, lastBattle, battleWins, stamina, lastMine, questProgress, questGoal, questClaimed, lastQuestReset) VALUES (?, ?, 0, 0, 0, NULL, NULL, NULL, NULL, 0, 0, 60, ?, 0, 0, NULL, ?)',
      userId,
      config.startingBalance,
      now,
      0
    );
    row = await dbGet('SELECT * FROM users WHERE userId = ?', userId);
  }
  return row;
}

// Returns { user, isNew } — isNew is true only on the very first interaction that creates the account.
async function getOrCreateUser(userId) {
  const existing = await dbGet('SELECT userId FROM users WHERE userId = ?', userId);
  if (existing) {
    return { user: await getUser(userId), isNew: false };
  }
  return { user: await getUser(userId), isNew: true };
}

// Read-only check: has this user already /start-ed (i.e. exists in the users table)?
// Unlike getOrCreateUser, this never creates a row.
async function userExists(userId) {
  const row = await dbGet('SELECT userId FROM users WHERE userId = ?', userId);
  return !!row;
}

async function updateBalance(userId, amount) {
  await getUser(userId); // make sure the row exists
  await dbRun('UPDATE users SET balance = balance + ? WHERE userId = ?', amount, userId);
}

async function setLastDaily(userId, timestamp) {
  await getUser(userId);
  await dbRun('UPDATE users SET lastDaily = ? WHERE userId = ?', timestamp, userId);
}

async function setLastWork(userId, timestamp) {
  await getUser(userId);
  await dbRun('UPDATE users SET lastWork = ? WHERE userId = ?', timestamp, userId);
}

async function setDailyStreak(userId, streak) {
  await getUser(userId);
  await dbRun('UPDATE users SET dailyStreak = ? WHERE userId = ?', streak, userId);
}

async function setEquip(userId, slot, itemIdOrNull) {
  await getUser(userId);
  await dbRun(`UPDATE users SET ${slot} = ? WHERE userId = ?`, itemIdOrNull, userId);
}

async function setLastBattle(userId, timestamp) {
  await getUser(userId);
  await dbRun('UPDATE users SET lastBattle = ? WHERE userId = ?', timestamp, userId);
}

async function incrementBattleWin(userId) {
  await getUser(userId);
  await dbRun('UPDATE users SET battleWins = battleWins + 1 WHERE userId = ?', userId);
}

async function setLastDailyDate(userId, dateString) {
  await getUser(userId);
  await dbRun('UPDATE users SET lastDailyDate = ? WHERE userId = ?', dateString, userId);
}

async function getLeaderboard(limit = 10) {
  return dbAll('SELECT * FROM users ORDER BY balance DESC LIMIT ?', limit);
}

async function deleteUser(userId) {
  await dbRun('DELETE FROM users WHERE userId = ?', userId);
  await dbRun('DELETE FROM inventory WHERE userId = ?', userId);
  await dbRun('DELETE FROM custom_roles WHERE userId = ?', userId);
  return true;
}

async function getAllUserIds() {
  return dbAll('SELECT userId FROM users');
}

// ---------------------------------------------------------------------------
// Inventory helpers
// ---------------------------------------------------------------------------
async function addItem(userId, itemId, qty = 1) {
  const existing = await dbGet('SELECT quantity FROM inventory WHERE userId = ? AND itemId = ?', userId, itemId);
  if (existing) {
    await dbRun('UPDATE inventory SET quantity = quantity + ? WHERE userId = ? AND itemId = ?', qty, userId, itemId);
  } else {
    await dbRun('INSERT INTO inventory (userId, itemId, quantity) VALUES (?, ?, ?)', userId, itemId, qty);
  }
}

async function getInventory(userId) {
  return dbAll('SELECT * FROM inventory WHERE userId = ? AND quantity > 0', userId);
}

async function removeItem(userId, itemId, qty = 1) {
  const existing = await dbGet('SELECT quantity FROM inventory WHERE userId = ? AND itemId = ?', userId, itemId);
  if (!existing) return;

  const newQty = existing.quantity - qty;
  if (newQty <= 0) {
    await dbRun('DELETE FROM inventory WHERE userId = ? AND itemId = ?', userId, itemId);
  } else {
    await dbRun('UPDATE inventory SET quantity = ? WHERE userId = ? AND itemId = ?', newQty, userId, itemId);
  }
}

// ---------------------------------------------------------------------------
// Mining stamina
// ---------------------------------------------------------------------------
const STAMINA_MAX = 100;
const STAMINA_START = 60;
const STAMINA_REGEN_MS = 2 * 60 * 1000; // 1 stamina per 2 minutes

// Recompute & persist a user's current stamina based on elapsed time since lastMine.
// Returns the user object with an up-to-date .stamina.
async function refreshStamina(userId) {
  const user = await getUser(userId);
  const now = Date.now();
  const elapsed = Math.max(0, now - user.lastMine);
  const regen = Math.floor(elapsed / STAMINA_REGEN_MS);
  if (regen > 0) {
    const newStamina = Math.min(STAMINA_MAX, user.stamina + regen);
    await dbRun('UPDATE users SET stamina = ?, lastMine = ? WHERE userId = ?', newStamina, now, userId);
    user.stamina = newStamina;
    user.lastMine = now;
  }
  return user;
}

// Try to spend `cost` stamina. Returns { ok, stamina } — ok=false if insufficient.
async function spendStamina(userId, cost) {
  const user = await refreshStamina(userId);
  if (user.stamina < cost) {
    return { ok: false, stamina: user.stamina };
  }
  await dbRun('UPDATE users SET stamina = ? WHERE userId = ?', user.stamina - cost, userId);
  return { ok: true, stamina: user.stamina - cost };
}

// Current stamina value (regen applied) without consuming.
async function getStamina(userId) {
  return (await refreshStamina(userId)).stamina;
}

// ---------------------------------------------------------------------------
// Daily Quest
// ---------------------------------------------------------------------------
const DAILY_QUESTS = [
  { type: 'battle', label: '⚔️ Win battles', goal: 3, reward: 800 },
  { type: 'mine', label: '⛏️ Mine', goal: 5, reward: 600 },
  { type: 'work', label: '🧭 Explore dungeons via /work', goal: 2, reward: 700 },
  { type: 'sell', label: '💰 Sell items to the shop', goal: 3, reward: 500 },
  { type: 'trade', label: '🔄 Complete a trade', goal: 1, reward: 900 },
];

// Return the quest definition for a given day offset (0 = today).
function questForDay(dayIndex) {
  return DAILY_QUESTS[((dayIndex % DAILY_QUESTS.length) + DAILY_QUESTS.length) % DAILY_QUESTS.length];
}

// Reset the user's daily quest if the day changed. Returns the active quest row.
async function getQuest(userId) {
  const user = await getUser(userId);
  const now = Date.now();
  const dayIndex = Math.floor(now / 86400000); // days since epoch

  if (user.lastQuestReset !== dayIndex) {
    const q = questForDay(dayIndex);
    await dbRun('UPDATE users SET questProgress = 0, questGoal = ?, questClaimed = NULL, lastQuestReset = ? WHERE userId = ?', q.goal, dayIndex, userId);
    user.questProgress = 0;
    user.questGoal = q.goal;
    user.questClaimed = null;
    user.lastQuestReset = dayIndex;
    return { ...q, progress: 0, claimed: false, dayIndex };
  }

  const q = questForDay(dayIndex);
  return { ...q, progress: user.questProgress, claimed: !!user.questClaimed, dayIndex };
}

// Increment the active quest's progress for the given action type.
async function incrementQuest(userId, actionType) {
  const user = await getUser(userId);
  const now = Date.now();
  const dayIndex = Math.floor(now / 86400000);

  if (user.lastQuestReset !== dayIndex) {
    await getQuest(userId);
    user.questProgress = 0;
  }

  const q = questForDay(dayIndex);
  if (q.type !== actionType) return null;
  if (user.questClaimed) return null; // already claimed

  const newProgress = Math.min(q.goal, user.questProgress + 1);
  await dbRun('UPDATE users SET questProgress = ? WHERE userId = ?', newProgress, userId);
  user.questProgress = newProgress;
  return { ...q, progress: newProgress, goal: q.goal, claimed: false };
}

// Mark today's quest as claimed.
async function setQuestClaimed(userId) {
  await getUser(userId);
  const today = new Date().toISOString().slice(0, 10);
  await dbRun('UPDATE users SET questClaimed = ? WHERE userId = ?', today, userId);
}

// ---------------------------------------------------------------------------
// Prefix helpers
// ---------------------------------------------------------------------------
async function getGuildPrefix(guildId, fallback) {
  if (!guildId) return fallback;
  const row = await dbGet('SELECT prefix FROM guild_prefixes WHERE guildId = ?', guildId);
  return row ? row.prefix : fallback;
}

async function getActivePrefixes(guildId, defaultPrefix, defaultAliases = []) {
  const customPrefix = guildId ? await dbGet('SELECT prefix FROM guild_prefixes WHERE guildId = ?', guildId) : null;
  const list = customPrefix ? [customPrefix.prefix] : [defaultPrefix, ...defaultAliases];
  return list.sort((a, b) => b.length - a.length);
}

async function setGuildPrefix(guildId, prefix) {
  await dbRun('INSERT OR REPLACE INTO guild_prefixes (guildId, prefix) VALUES (?, ?)', guildId, prefix);
}

// ---------------------------------------------------------------------------
// Custom role helpers
// ---------------------------------------------------------------------------
async function getCustomRole(userId, guildId) {
  return await dbGet('SELECT * FROM custom_roles WHERE userId = ? AND guildId = ?', userId, guildId);
}

async function setCustomRole(userId, guildId, roleId, roleName, roleColor) {
  const now = Date.now();
  await dbRun(
    'INSERT OR REPLACE INTO custom_roles (userId, guildId, roleId, roleName, roleColor, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
    userId,
    guildId,
    roleId,
    roleName,
    roleColor,
    now
  );
}

async function deleteCustomRole(userId, guildId) {
  await dbRun('DELETE FROM custom_roles WHERE userId = ? AND guildId = ?', userId, guildId);
}

// ---------------------------------------------------------------------------
// Global settings (e.g. maintenance)
// ---------------------------------------------------------------------------
async function getSetting(key, fallback = null) {
  const row = await dbGet('SELECT value FROM global_settings WHERE key = ?', key);
  return row ? row.value : fallback;
}

// ── Per-user language (i18n) ───────────────────────────────────────────────
async function getUserLang(userId) {
  const row = await dbGet('SELECT lang FROM user_settings WHERE userId = ?', userId);
  return row ? row.lang : 'en';
}

async function setUserLang(userId, lang) {
  await dbRun('INSERT INTO user_settings (userId, lang) VALUES (?, ?) ON CONFLICT(userId) DO UPDATE SET lang = excluded.lang', userId, lang);
}

async function setSetting(key, value) {
  await dbRun('INSERT OR REPLACE INTO global_settings (key, value) VALUES (?, ?)', key, String(value));
}

// ---------------------------------------------------------------------------
// RPG Leveling & XP Progression
// ---------------------------------------------------------------------------
const MAX_LEVEL = 999;

function getXpForLevel(level) {
  if (level >= MAX_LEVEL) return Infinity;
  return Math.floor(100 * Math.pow(level, 1.6));
}

async function getLevelLeaderboard(limit = 10) {
  return dbAll('SELECT userId, level, xp FROM users ORDER BY level DESC, xp DESC LIMIT ?', limit);
}

async function addXp(userId, amount) {
  const user = await getUser(userId);
  let currentLevel = Math.max(1, user.level || 1);
  let currentXp = Math.max(0, user.xp || 0);

  if (currentLevel >= MAX_LEVEL) {
    return {
      leveledUp: false,
      oldLevel: MAX_LEVEL,
      newLevel: MAX_LEVEL,
      currentXp: 0,
      neededXp: getXpForLevel(MAX_LEVEL),
      totalCoinsReward: 0,
      cratesReward: [],
    };
  }

  const oldLevel = currentLevel;
  let remainingXp = currentXp + amount;
  let neededXp = getXpForLevel(currentLevel);
  let totalCoinsReward = 0;
  const cratesReward = [];

  while (currentLevel < MAX_LEVEL && remainingXp >= neededXp) {
    remainingXp -= neededXp;
    currentLevel += 1;

    // Coins reward: (1,000 * level) + random (200 - 500 * level)
    const baseCoins = 1000 * currentLevel;
    const randomBonus = Math.floor(Math.random() * (300 * currentLevel) + (200 * currentLevel));
    const levelCoins = baseCoins + randomBonus;
    totalCoinsReward += levelCoins;

    // Crate reward per level:
    // Kelipatan 100 (Level 100, 200, 300, ...) -> crate_legendary
    // Kelipatan 10 (Level 10, 20, 30, ...) -> crate_rare
    // Level biasa (Level 2, 3, 4, 5, ...) -> crate_common
    let crateId = 'crate_common';
    if (currentLevel % 100 === 0) {
      crateId = 'crate_legendary';
    } else if (currentLevel % 10 === 0) {
      crateId = 'crate_rare';
    }
    cratesReward.push(crateId);
    await addItem(userId, crateId, 1);

    neededXp = getXpForLevel(currentLevel);
  }

  if (currentLevel >= MAX_LEVEL) {
    remainingXp = 0;
  }

  if (totalCoinsReward > 0) {
    await updateBalance(userId, totalCoinsReward);
  }

  await dbRun('UPDATE users SET level = ?, xp = ? WHERE userId = ?', currentLevel, remainingXp, userId);

  return {
    leveledUp: currentLevel > oldLevel,
    oldLevel,
    newLevel: currentLevel,
    currentXp: remainingXp,
    neededXp: getXpForLevel(currentLevel),
    totalCoinsReward,
    cratesReward,
  };
}

// -------------------------------------------------------------------
// Streak system helpers
// -------------------------------------------------------------------
// YYYY-MM-DD in WIB (UTC+7). Pure calendar date — day boundary at 00:00 WIB.
function wibDateStr(ts = Date.now()) {
  return new Date(ts + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// WIB calendar-day difference: 0 = same day, 1 = yesterday, 2+ = missed days.
function dayDiffWIB(fromDateStr, toTs = Date.now()) {
  const from = new Date(fromDateStr + 'T00:00:00+07:00').getTime();
  const to = new Date(wibDateStr(toTs) + 'T00:00:00+07:00').getTime();
  return Math.round((to - from) / (24 * 60 * 60 * 1000));
}

async function registerStreak(userId, guildId) {
  const today = wibDateStr();
  await dbRun(
    'INSERT OR REPLACE INTO streak_registered (userId, guildId, current_streak, longest_streak, last_chat_date, frozen) VALUES (?, ?, 1, 1, ?, 0)',
    userId, guildId, today
  );
  return { userId, guildId, current_streak: 1, longest_streak: 1, last_chat_date: today, frozen: 0 };
}

async function getStreakUser(userId) {
  return dbGet('SELECT * FROM streak_registered WHERE userId = ?', userId);
}

// Real-time upsert on every qualifying chat. Computes the new streak values on
// the JS side (date-based), then writes them immediately — no batching.
// Returns the fresh row.
async function upsertStreak(userId, guildId, nextStreak, today) {
  const row = await getStreakUser(userId);
  const longest = Math.max(row?.longest_streak || 0, nextStreak);
  await dbRun(
    'INSERT OR REPLACE INTO streak_registered (userId, guildId, current_streak, longest_streak, last_chat_date, frozen) VALUES (?, ?, ?, ?, ?, 0)',
    userId, guildId || row?.guildId, nextStreak, longest, today
  );
  return getStreakUser(userId);
}

// Restore: clear frozen and re-light the fire with today's date.
async function unfreezeStreak(userId) {
  await dbRun(
    'UPDATE streak_registered SET frozen = 0, last_chat_date = ? WHERE userId = ?',
    wibDateStr(), userId
  );
}

async function freezeStreak(userId) {
  await dbRun('UPDATE streak_registered SET frozen = 1 WHERE userId = ?', userId);
}

async function getAllStreakUsers() {
  return dbAll('SELECT * FROM streak_registered');
}

// Top streak holders (active, not frozen)
async function getStreakLeaderboard(limit = 10) {
  return dbAll(
    'SELECT * FROM streak_registered WHERE frozen = 0 ORDER BY current_streak DESC, last_chat_date ASC LIMIT ?',
    limit
  );
}

async function getStreakSetting(key, fallback = null) {
  const row = await dbGet('SELECT value FROM streak_settings WHERE key = ?', key);
  return row ? row.value : fallback;
}

async function setStreakSetting(key, value) {
  await dbRun('INSERT OR REPLACE INTO streak_settings (key, value) VALUES (?, ?)', key, String(value));
}

async function deleteStreakUser(userId) {
  await dbRun('DELETE FROM streak_registered WHERE userId = ?', userId);
}

// Clean up inactive streak records (default >= 3 days without chat)
// Keeps database lean and handles automatic cleanup.
// Frozen rows are kept: they can still be restored with /restore streak.
async function cleanupInactiveStreaks(maxInactiveDays = 3) {
  const cutoffDate = new Date(Date.now() + 7 * 60 * 60 * 1000 - maxInactiveDays * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const result = await dbRun(
    'DELETE FROM streak_registered WHERE frozen = 0 AND last_chat_date IS NOT NULL AND last_chat_date <= ?',
    cutoffDate
  );
  return result?.changes || 0;
}

// Admin helper: set a user's streak to an arbitrary value. The streak starts in
// a "pending activation" state (last_chat_date = NULL) — it only becomes active
// once the user chats in ANY channel (handled in streakService.heartbeatIfActive).
async function setStreakForUser(userId, streak, guildId) {
  await dbRun(
    'INSERT OR REPLACE INTO streak_registered (userId, guildId, current_streak, longest_streak, last_chat_date, frozen) VALUES (?, ?, ?, ?, NULL, 0)',
    userId, guildId, streak, streak
  );
}

// ---------------------------------------------------------------------------
// Claim rewards
// ---------------------------------------------------------------------------
async function createReward(guildId, channelId, amount, note, expiresAt, createdBy) {
  const res = await dbRun(
    'INSERT INTO rewards (guildId, channelId, amount, note, expiresAt, createdBy, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
    guildId, channelId, amount, note, expiresAt, createdBy, Date.now()
  );
  return getReward(Number(res?.lastInsertRowid));
}

async function getReward(id) {
  return id ? dbGet('SELECT * FROM rewards WHERE id = ?', id) : null;
}

// Active (non-cancelled) rewards, newest first — used by /reward cancel picker.
async function listActiveRewards() {
  return dbAll('SELECT * FROM rewards WHERE cancelled = 0 ORDER BY id DESC LIMIT 25');
}

async function cancelReward(id) {
  await dbRun('UPDATE rewards SET cancelled = 1 WHERE id = ?', id);
}

async function setRewardMessage(id, messageId) {
  await dbRun('UPDATE rewards SET messageId = ? WHERE id = ?', messageId, id);
}

// Returns true only for the user's first claim — the PK on reward_claims makes
// a double claim impossible even under concurrent button clicks.
async function claimReward(rewardId, userId) {
  const res = await dbRun(
    'INSERT OR IGNORE INTO reward_claims (rewardId, userId, claimedAt) VALUES (?, ?, ?)',
    rewardId, userId, Date.now()
  );
  return (res?.changes || 0) > 0;
}

// ---------------------------------------------------------------------------
// Lunethle (daily word puzzle)
// ---------------------------------------------------------------------------
// The answer for a date is picked ONCE and persisted; every later call returns
// the same word, so restarts and concurrent players can never diverge.
async function getOrCreatePuzzle(date, pickWord) {
  const existing = await dbGet('SELECT word FROM wordle_puzzles WHERE date = ?', date);
  if (existing) return existing.word;
  await dbRun('INSERT OR IGNORE INTO wordle_puzzles (date, word) VALUES (?, ?)', date, pickWord());
  const row = await dbGet('SELECT word FROM wordle_puzzles WHERE date = ?', date);
  return row.word;
}

async function getWordleGame(userId, date) {
  const row = await dbGet('SELECT * FROM wordle_games WHERE userId = ? AND date = ?', userId, date);
  if (!row) return null;
  return { ...row, guesses: JSON.parse(row.guesses || '[]') };
}

async function createWordleGame(userId, date) {
  const now = Date.now();
  await dbRun(
    "INSERT OR IGNORE INTO wordle_games (userId, date, guesses, status, reward, createdAt, updatedAt) VALUES (?, ?, '[]', 'playing', 0, ?, ?)",
    userId, date, now, now
  );
  return getWordleGame(userId, date);
}

// Persist the in-progress guess list. Only touches rows that are still playing.
async function saveWordleGuesses(userId, date, guesses) {
  const r = await dbRun(
    "UPDATE wordle_games SET guesses = ?, updatedAt = ? WHERE userId = ? AND date = ? AND status = 'playing'",
    JSON.stringify(guesses), Date.now(), userId, date
  );
  return r.changes > 0;
}

// Atomically finish a game. The `status = 'playing'` guard makes this a
// compare-and-swap: exactly one concurrent call can flip the row, so a reward
// can never be granted twice.
async function finishWordleGame(userId, date, status, reward, guesses) {
  const r = await dbRun(
    "UPDATE wordle_games SET status = ?, reward = ?, guesses = ?, updatedAt = ? WHERE userId = ? AND date = ? AND status = 'playing'",
    status, reward, JSON.stringify(guesses), Date.now(), userId, date
  );
  return r.changes > 0;
}

async function getWordleStats(userId) {
  const row = await dbGet('SELECT * FROM wordle_stats WHERE userId = ?', userId);
  if (!row) {
    return {
      userId,
      games: 0,
      wins: 0,
      losses: 0,
      total_guesses: 0,
      current_streak: 0,
      best_streak: 0,
      last_played_date: null,
      last_won_date: null,
      coins_earned: 0,
    };
  }
  // Lazy streak expiry: a full missed WIB day kills the current streak. Computed
  // on read (like the chat-streak system) so nothing needs a background job.
  if (row.current_streak > 0 && row.last_won_date && dayDiffWIB(row.last_won_date, Date.now()) > 1) {
    await dbRun('UPDATE wordle_stats SET current_streak = 0 WHERE userId = ?', userId);
    row.current_streak = 0;
  }
  return row;
}

// Record one finished game. `won` is decided by the caller; streaks are
// calendar-based: a win on consecutive WIB days extends, anything else restarts.
async function recordWordleResult(userId, date, won, guessCount, reward) {
  const s = await getWordleStats(userId);
  let current = s.current_streak || 0;

  if (won) {
    current = s.last_won_date && dayDiffWIB(s.last_won_date, new Date(date + 'T12:00:00+07:00').getTime()) === 1
      ? current + 1
      : 1;
  } else {
    current = 0;
  }

  const best = Math.max(s.best_streak || 0, current);
  const fields = {
    games: (s.games || 0) + 1,
    wins: (s.wins || 0) + (won ? 1 : 0),
    losses: (s.losses || 0) + (won ? 0 : 1),
    total_guesses: (s.total_guesses || 0) + guessCount,
    current_streak: current,
    best_streak: best,
    last_played_date: date,
    last_won_date: won ? date : s.last_won_date,
    coins_earned: (s.coins_earned || 0) + reward,
  };

  await dbRun(
    `INSERT OR REPLACE INTO wordle_stats
       (userId, games, wins, losses, total_guesses, current_streak, best_streak, last_played_date, last_won_date, coins_earned)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    userId, fields.games, fields.wins, fields.losses, fields.total_guesses,
    fields.current_streak, fields.best_streak, fields.last_played_date, fields.last_won_date, fields.coins_earned
  );
  return fields;
}

// Full stats table, ordered by the leaderboard priority. Expiry filtering is done
// by the caller (it needs the "yesterday" reference date).
async function getWordleStatsAll() {
  return dbAll('SELECT * FROM wordle_stats WHERE games > 0 ORDER BY current_streak DESC, best_streak DESC, wins DESC');
}

// Number of puzzles a user participated in within [startDate, endDate).
async function countWordleGamesBetween(userId, startDate, endDate) {
  const row = await dbGet(
    'SELECT COUNT(*) AS c FROM wordle_games WHERE userId = ? AND date >= ? AND date < ?',
    userId, startDate, endDate
  );
  return row ? Number(row.c) : 0;
}

// Insert a salary row. Returns true only for the single call that actually
// inserted it — the PK (period, userId) makes duplicate payment impossible.
async function claimWordleSalary(period, userId, rank, amount) {
  const r = await dbRun(
    "INSERT OR IGNORE INTO wordle_salary (period, userId, rank, amount, status, paid_at) VALUES (?, ?, ?, ?, 'paid', ?)",
    period, userId, rank, amount, Date.now()
  );
  return r.changes > 0;
}

async function getWordleSalaryRows(period) {
  return dbAll('SELECT * FROM wordle_salary WHERE period = ?', period);
}

async function getLastWordleSalaryPeriod() {
  return getSetting('wordle_salary_last_period', null);
}

async function setLastWordleSalaryPeriod(period) {
  return setSetting('wordle_salary_last_period', period);
}

async function getWordleSalaryForUser(userId, limit = 5) {
  return dbAll('SELECT * FROM wordle_salary WHERE userId = ? ORDER BY period DESC LIMIT ?', userId, limit);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
// Every public function runs inside dbQueue() so that concurrent command
// handlers never touch the connection at overlapping times, AND so every call
// waits for schema init. Callers `await` these (they are all async).
module.exports = {
  getUser: (userId) => dbQueue(() => getUser(userId)),
  getOrCreateUser: (userId) => dbQueue(() => getOrCreateUser(userId)),
  userExists: (userId) => dbQueue(() => userExists(userId)),
  updateBalance: (userId, amount) => dbQueue(() => updateBalance(userId, amount)),
  setLastDaily: (userId, ts) => dbQueue(() => setLastDaily(userId, ts)),
  setLastWork: (userId, ts) => dbQueue(() => setLastWork(userId, ts)),
  setDailyStreak: (userId, s) => dbQueue(() => setDailyStreak(userId, s)),
  setLastDailyDate: (userId, d) => dbQueue(() => setLastDailyDate(userId, d)),
  setEquip: (userId, slot, item) => dbQueue(() => setEquip(userId, slot, item)),
  setLastBattle: (userId, ts) => dbQueue(() => setLastBattle(userId, ts)),
  incrementBattleWin: (userId) => dbQueue(() => incrementBattleWin(userId)),
  getLeaderboard: (limit = 10) => dbQueue(() => getLeaderboard(limit)),
  deleteUser: (userId) => dbQueue(() => deleteUser(userId)),
  getAllUserIds: () => dbQueue(() => getAllUserIds()),
  addItem: (userId, itemId, qty = 1) => dbQueue(() => addItem(userId, itemId, qty)),
  getInventory: (userId) => dbQueue(() => getInventory(userId)),
  removeItem: (userId, itemId, qty = 1) => dbQueue(() => removeItem(userId, itemId, qty)),
  getGuildPrefix: (guildId, fallback) => dbQueue(() => getGuildPrefix(guildId, fallback)),
  getActivePrefixes: (guildId, p, aliases) => dbQueue(() => getActivePrefixes(guildId, p, aliases)),
  setGuildPrefix: (guildId, prefix) => dbQueue(() => setGuildPrefix(guildId, prefix)),
  getCustomRole: (userId, guildId) => dbQueue(() => getCustomRole(userId, guildId)),
  setCustomRole: (userId, guildId, roleId, roleName, roleColor) => dbQueue(() => setCustomRole(userId, guildId, roleId, roleName, roleColor)),
  deleteCustomRole: (userId, guildId) => dbQueue(() => deleteCustomRole(userId, guildId)),
  getSetting: (key, fallback) => dbQueue(() => getSetting(key, fallback)),
  setSetting: (key, value) => dbQueue(() => setSetting(key, value)),
  // mining
  STAMINA_MAX,
  STAMINA_START,
  STAMINA_REGEN_MS,
  getStamina: (userId) => dbQueue(() => getStamina(userId)),
  spendStamina: (userId, cost) => dbQueue(() => spendStamina(userId, cost)),
  // quest
  getQuest: (userId) => dbQueue(() => getQuest(userId)),
  incrementQuest: (userId, actionType) => dbQueue(() => incrementQuest(userId, actionType)),
  setQuestClaimed: (userId) => dbQueue(() => setQuestClaimed(userId)),
  DAILY_QUESTS,
  questForDay: (dayIndex) => dbQueue(() => questForDay(dayIndex)),
  // leveling
  MAX_LEVEL,
  getXpForLevel,
  getLevelLeaderboard: (limit = 10) => dbQueue(() => getLevelLeaderboard(limit)),
  addXp: (userId, amount) => dbQueue(() => addXp(userId, amount)),
  // streak
  registerStreak: (userId, guildId) => dbQueue(() => registerStreak(userId, guildId)),
  getStreakUser: (userId) => dbQueue(() => getStreakUser(userId)),
  upsertStreak: (userId, guildId, nextStreak, today) => dbQueue(() => upsertStreak(userId, guildId, nextStreak, today)),
  unfreezeStreak: (userId) => dbQueue(() => unfreezeStreak(userId)),
  freezeStreak: (userId) => dbQueue(() => freezeStreak(userId)),
  getAllStreakUsers: () => dbQueue(() => getAllStreakUsers()),
  getStreakLeaderboard: (limit = 10) => dbQueue(() => getStreakLeaderboard(limit)),
  getStreakSetting: (key, fallback) => dbQueue(() => getStreakSetting(key, fallback)),
  getUserLang: (userId) => dbQueue(() => getUserLang(userId)),
  setUserLang: (userId, lang) => dbQueue(() => setUserLang(userId, lang)),
  setStreakSetting: (key, value) => dbQueue(() => setStreakSetting(key, value)),
  deleteStreakUser: (userId) => dbQueue(() => deleteStreakUser(userId)),
  cleanupInactiveStreaks: (maxInactiveDays) => dbQueue(() => cleanupInactiveStreaks(maxInactiveDays)),
  setStreakForUser: (userId, streak, guildId) => dbQueue(() => setStreakForUser(userId, streak, guildId)),
  // rewards
  createReward: (...args) => dbQueue(() => createReward(...args)),
  getReward: (id) => dbQueue(() => getReward(id)),
  listActiveRewards: () => dbQueue(() => listActiveRewards()),
  cancelReward: (id) => dbQueue(() => cancelReward(id)),
  setRewardMessage: (id, messageId) => dbQueue(() => setRewardMessage(id, messageId)),
  claimReward: (rewardId, userId) => dbQueue(() => claimReward(rewardId, userId)),
  // lunethle
  getOrCreatePuzzle: (date, pickWord) => dbQueue(() => getOrCreatePuzzle(date, pickWord)),
  getWordleGame: (userId, date) => dbQueue(() => getWordleGame(userId, date)),
  createWordleGame: (userId, date) => dbQueue(() => createWordleGame(userId, date)),
  saveWordleGuesses: (userId, date, g) => dbQueue(() => saveWordleGuesses(userId, date, g)),
  finishWordleGame: (userId, date, status, reward, g) => dbQueue(() => finishWordleGame(userId, date, status, reward, g)),
  getWordleStats: (userId) => dbQueue(() => getWordleStats(userId)),
  recordWordleResult: (userId, date, won, n, reward) => dbQueue(() => recordWordleResult(userId, date, won, n, reward)),
  getWordleStatsAll: () => dbQueue(() => getWordleStatsAll()),
  countWordleGamesBetween: (userId, a, b) => dbQueue(() => countWordleGamesBetween(userId, a, b)),
  claimWordleSalary: (p, u, r, a) => dbQueue(() => claimWordleSalary(p, u, r, a)),
  getWordleSalaryRows: (p) => dbQueue(() => getWordleSalaryRows(p)),
  getLastWordleSalaryPeriod: () => dbQueue(() => getLastWordleSalaryPeriod()),
  setLastWordleSalaryPeriod: (p) => dbQueue(() => setLastWordleSalaryPeriod(p)),
  getWordleSalaryForUser: (u, l) => dbQueue(() => getWordleSalaryForUser(u, l)),
  wibDateStr,
  dayDiffWIB,
};