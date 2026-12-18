const fs = require('fs');
const path = require('path');
const { Client, GatewayIntentBits, Collection, Events, PermissionFlagsBits, ActivityType } = require('discord.js');
require('dotenv').config();
const config = require('./config');
const { getActivePrefixes, userExists, getSetting, deleteUser, getAllUserIds } = require('./database');
const { buildFakeInteraction, hasRequiredPermission } = require('./prefixAdapter');
const { buildEmbed: buildHelpEmbed, buildSelectRow: buildHelpSelectRow } = require('./commands/help');
const { ensureUserLang, tSync: T, fmtNum } = require('./i18n');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers, // required to detect member leave and sync roster
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, // required to read prefix command message content
    GatewayIntentBits.GuildVoiceStates, // required to detect voice channels and members in voice
  ],
});
client.commands = new Collection();

// --- MAINTENANCE CHECK HELPER ---
async function isMaintenanceBlocked(userId, channelId, memberPermissions, guild, commandName) {
  // Never block the maintenance toggle command itself
  if (commandName === 'maintenance') return false;

  const mode = await getSetting('maintenance_mode', 'off');
  if (mode !== 'on') return false;

  // Server owners or administrators can always run commands
  if (guild && guild.ownerId === userId) return false;
  if (memberPermissions?.has(PermissionFlagsBits.Administrator)) return false;

  // Whitelisted dev/testing channel can always run commands
  if (channelId && String(channelId) === String(config.maintenance?.allowedChannelId)) return false;

  return true;
}
function getMaintenanceMessage(userId) {
  return T(userId, 'common.maintenance');
}
// ---------------------------------

// --- SISTEM ANTI-SPAM COOLDOWN ---
const cooldowns = new Collection();
function checkCooldown(userId, commandName, cooldownSeconds = 3) {
  if (!cooldowns.has(commandName)) {
    cooldowns.set(commandName, new Collection());
  }
  const now = Date.now();
  const timestamps = cooldowns.get(commandName);
  const cooldownAmount = cooldownSeconds * 1000;

  if (timestamps.has(userId)) {
    const expirationTime = timestamps.get(userId) + cooldownAmount;
    if (now < expirationTime) {
      const timeLeft = ((expirationTime - now) / 1000).toFixed(1);
      return T(userId, 'common.cooldown', { seconds: timeLeft });
    }
  }
  timestamps.set(userId, now);
  setTimeout(() => timestamps.delete(userId), cooldownAmount);
  return null;
}

// Match a prefix command flexibly across all active prefixes (longest first).
// Ensures e.g. "lulanguage indonesia", "lu language indonesia", "lunecoin", "lu coin" all resolve cleanly.
function matchPrefixCommand(content, activePrefixes, commands) {
  const trimmed = String(content || '').trim();
  const lower = trimmed.toLowerCase();
  for (const p of activePrefixes) {
    if (!lower.startsWith(p.toLowerCase())) continue;
    const withoutPrefix = trimmed.slice(p.length).trim();
    if (!withoutPrefix) continue;
    const parts = withoutPrefix.split(/\s+/);
    const commandName = parts[0].toLowerCase();
    const restArgs = parts.slice(1);
    if (restArgs[0]?.toLowerCase() === 'info' && ['s', 'cf', 'g', 'slots', 'coinflip', 'gambling'].includes(commandName)) {
      const gamblingCmd = commands.get('gambling');
      if (gamblingCmd) return { matchedPrefix: p, commandName, restArgs, gamblingInfo: true, command: gamblingCmd };
    }
    const command = commands.get(commandName);
    if (command) {
      return { matchedPrefix: p, commandName, restArgs, gamblingInfo: false, command };
    }
  }
  return null;
}
// ---------------------------------

// Prevent the bot from crashing entirely on unhandled rejections/exceptions anywhere.
// Just log to the terminal, bot keeps running.
process.on('unhandledRejection', (err) => {
  console.error('⚠️ Unhandled rejection (bot keeps running):', err);
});
process.on('uncaughtException', (err) => {
  console.error('⚠️ Uncaught exception (bot keeps running):', err);
});

const commandsPath = path.join(__dirname, 'commands');
const commandFiles = fs.readdirSync(commandsPath).filter((f) => f.endsWith('.js'));

const loadedCommands = [];
for (const file of commandFiles) {
  const command = require(path.join(commandsPath, file));
  loadedCommands.push(command);
  client.commands.set(command.data.name, command);
}
// Register aliases after primary names so an alias never shadows a real command name.
for (const command of loadedCommands) {
  for (const alias of command.aliases || []) {
    const key = alias.toLowerCase();
    if (!client.commands.has(key)) client.commands.set(key, command);
  }
}

client.once(Events.ClientReady, async (c) => {
  console.log(`✅ Bot online as ${c.user.tag}`);
  console.log(`✅ Guilds: ${c.guilds.cache.size}`);

  // Auto-register slash commands setiap bot start (supaya command baru langsung aktif tanpa deploy manual)
  try {
    const { REST, Routes } = require('discord.js');
    const rest = new REST().setToken(process.env.DISCORD_TOKEN);
    const commandPayloads = loadedCommands.map((cmd) => cmd.data.toJSON());
    const guildId = process.env.GUILD_ID;
    if (guildId) {
      await rest.put(
        Routes.applicationGuildCommands(c.application.id, guildId),
        { body: commandPayloads }
      );
      console.log(`✅ Slash commands (${commandPayloads.length}) registered to guild ${guildId}.`);
    } else {
      await rest.put(
        Routes.applicationCommands(c.application.id),
        { body: commandPayloads }
      );
      console.log(`✅ Slash commands (${commandPayloads.length}) registered globally.`);
    }
  } catch (err) {
    console.error('⚠️ Gagal register slash commands:', err.message);
  }

  // Set bot status & activity
  c.user.setPresence({
    status: 'online',
    activities: [{
      name: 'Agent LUNETH from LUNERA',
      type: ActivityType.Playing,
    }],
  });

  // Periodic check to keep Top 1 Leaderboard role synced
  const { getLeaderboard } = require('./database');
  const { syncTopRole } = require('./commands/leaderboard');

  async function checkTop1() {
    try {
      const top = await getLeaderboard(1);
      if (top.length > 0 && top[0]?.userId) {
        for (const guild of c.guilds.cache.values()) {
          await syncTopRole(guild, top[0].userId);
        }
      }
    } catch (e) {
      console.error('⚠️ Top role background sync error:', e.message);
    }
  }

  // Cleanup any members in the database who are no longer in any server
  async function cleanupDepartedMembers() {
    try {
      const allUsers = await getAllUserIds();
      let purged = 0;
      for (const row of allUsers) {
        let isPresent = false;
        for (const guild of c.guilds.cache.values()) {
          const member = await guild.members.fetch(row.userId).catch(() => null);
          if (member) {
            isPresent = true;
            break;
          }
        }
        if (!isPresent) {
          await deleteUser(row.userId);
          purged++;
        }
      }
      if (purged > 0) {
        console.log(`🧹 Auto-cleaned ${purged} departed member(s) from database.`);
      }
    } catch (err) {
      console.error('⚠️ Error during departed members cleanup:', err.message);
    }
  }

  // Sync booster list into boosterStore for the website (/api/boosters)
  async function syncBoosters() {
    try {
      const { setBoosters } = require('./boosterStore');
      const collected = [];
      for (const guild of c.guilds.cache.values()) {
        // fetch to ensure cache is populated
        await guild.members.fetch().catch(() => { });
        for (const m of guild.members.cache.values()) {
          if (m.premiumSince != null) {
            collected.push({
              id: m.id,
              tag: m.user?.tag || m.user?.username || m.id,
              displayName: m.displayName || m.user?.username || m.id,
              avatar: m.user?.displayAvatarURL({ size: 128, extension: 'png' }) || null,
              premiumSince: m.premiumSince ? m.premiumSince.toISOString() : null,
              guildName: guild.name,
            });
          }
        }
      }
      // deduplicate by id
      const seen = new Set();
      const unique = collected.filter(b => { if (seen.has(b.id)) return false; seen.add(b.id); return true; });
      require('./boosterStore').setBoosters(unique);
    } catch (e) {
      console.error('⚠️ Booster sync error:', e.message);
    }
  }

  syncBoosters();
  setInterval(syncBoosters, 5 * 60 * 1000);

  // Publish guild member count & channel list for the website /admin panel
  const { setMemberCount, setGuildChannels } = require('./guildInfo');
  const LUNERA_ID = '1416799484511391754';
  function syncMemberCount() {
    const g = c.guilds.cache.get(LUNERA_ID) || c.guilds.cache.first();
    if (g) {
      setMemberCount(g.memberCount);
      const channels = Array.from(g.channels.cache.values())
        .filter((ch) => ch && !ch.isThread?.() && ch.type !== 4)
        .map((ch) => ({
          id: ch.id,
          name: ch.name,
          type: ch.isVoiceBased?.() ? 'voice' : 'text',
          parentName: ch.parent?.name || '',
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      setGuildChannels(channels);
    }
  }
  syncMemberCount();
  setInterval(syncMemberCount, 5 * 60 * 1000);

  cleanupDepartedMembers();

  // Ensure admin config, locale overrides, & AI settings from DB are loaded.
  await require('./settingsStore').loadOverrides().catch(() => {});
  await require('./aiService').loadAiSettings().catch(() => {});

  // Streak system: real-time WIB date logic (no interval maintenance needed —
  // a missed day is detected lazily on next chat), plus cron reminders.
  const cron = require('node-cron');
  const { sendReminder } = require('./streakService');
  for (const { hour, minute } of config.streak.reminderCron) {
    cron.schedule(`${minute} ${hour} * * *`, () => sendReminder(c, config).catch(() => { }), {
      timezone: 'Asia/Jakarta',
    });
    console.log(`✅ Streak reminder scheduled at ${hour}:${String(minute).padStart(2, '0')} Asia/Jakarta`);
  }

  // Lunethle weekly salary: paid once per completed weekly period. The payout is
  // idempotent (period marker + PK on wordle_salary), so running it at boot and
  // daily is safe and a restart can never double-pay.
  const { runWeeklySalary } = require('./wordleService');
  const db = require('./database');
  const salaryTick = () =>
    runWeeklySalary(db)
      .then(({ period, paid }) => {
        if (paid.length) console.log(`💰 Lunethle salary ${period}: paid ${paid.length} player(s).`);
      })
      .catch((e) => console.error('⚠️ Lunethle salary error:', e.message || e));
  salaryTick();
  cron.schedule('5 0 * * *', salaryTick, { timezone: 'Asia/Jakarta' });
  console.log('✅ Lunethle weekly salary scheduled at 00:05 Asia/Jakarta (daily check).');

  // Streak cleanup: delete users who haven't chatted for 3+ days to keep DB lean.
  const streakCleanupTick = () =>
    db.cleanupInactiveStreaks(3)
      .then((count) => {
        if (count > 0) console.log(`🧹 Streak cleanup: pruned ${count} inactive streak user(s) (>= 3 days inactive).`);
      })
      .catch((e) => console.error('⚠️ Streak cleanup error:', e.message || e));
  streakCleanupTick();
  cron.schedule('10 0 * * *', streakCleanupTick, { timezone: 'Asia/Jakarta' });
  console.log('✅ Inactive streak cleaner scheduled at 00:10 Asia/Jakarta (daily).');

  // Initial sync & intervals
  checkTop1();
  syncBoosters();
  setInterval(checkTop1, 5 * 60 * 1000);
  setInterval(syncBoosters, 10 * 60 * 1000);
});

// Organic AI new-member greeting (sparingly greets 0-2 joiners per WIB day)
client.on(Events.GuildMemberAdd, (member) => {
  const { maybeGreetNewMember } = require('./aiService');
  maybeGreetNewMember(member, client).catch((err) =>
    console.warn('⚠️ AI welcome error:', err?.message || err)
  );
});

// Auto-delete user from database when they leave the server
client.on(Events.GuildMemberRemove, async (member) => {
  try {
    const userId = member.id || member.user?.id;
    if (!userId) return;

    // Check if the user is still in any other guild the bot is in
    let inOtherGuild = false;
    for (const guild of client.guilds.cache.values()) {
      if (guild.id === member.guild?.id) continue;
      const otherMember = await guild.members.fetch(userId).catch(() => null);
      if (otherMember) {
        inOtherGuild = true;
        break;
      }
    }

    if (!inOtherGuild) {
      await deleteUser(userId);
      console.log(`🗑️ Member left (${member.guild?.name || 'server'}): Purged user ${userId} (${member.user?.tag || 'unknown'}) from database.`);
    }
  } catch (err) {
    console.error('❌ Failed to auto-delete departed member from database:', err);
  }
});

// Keep website booster list in sync in real time
client.on(Events.GuildMemberUpdate, async (oldMember, newMember) => {
  if (oldMember?.premiumSince === newMember?.premiumSince) return;
  // re-run full scan (cheap vs complex delta logic)
  try {
    const collected = [];
    for (const guild of client.guilds.cache.values()) {
      for (const m of guild.members.cache.values()) {
        if (m.premiumSince != null) {
          collected.push({ id: m.id, tag: m.user?.tag || m.user?.username || m.id, displayName: m.displayName || m.user?.username || m.id, avatar: m.user?.displayAvatarURL({ size: 128, extension: 'png' }) || null, premiumSince: m.premiumSince.toISOString(), guildName: guild.name });
        }
      }
    }
    const seen = new Set();
    require('./boosterStore').setBoosters(collected.filter(b => { if (seen.has(b.id)) return false; seen.add(b.id); return true; }));
  } catch { }
});

client.on(Events.Debug, (info) => {
  if (info.includes('[WS]') || info.includes('Heartbeat') || info.includes('Session')) {
    console.log(`[DEBUG WS] ${info}`);
  }
});
client.on(Events.Warn, (info) => {
  console.warn(`[WARN] ${info}`);
});

client.on(Events.ShardDisconnect, (id, event) => {
  console.warn(`⚠️ Shard ${id} disconnected. Code: ${event.code}, Reason: ${event.reason}`);
});

client.on(Events.ShardReconnecting, (id) => {
  console.log(`🔄 Shard ${id} reconnecting...`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.user?.id) await ensureUserLang(interaction.user.id);
  // /help category filter dropdown — anyone viewing the message can use it.
  if (interaction.isStringSelectMenu() && interaction.customId === 'help_category_select') {
    const selected = interaction.values[0];
    const [activePrefix] = await getActivePrefixes(interaction.guild?.id, config.prefix, config.prefixAliases);
    const isAdmin = !!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);

    try {
      await interaction.update({
        embeds: [buildHelpEmbed(selected, activePrefix, isAdmin, interaction.user.id)],
        components: [buildHelpSelectRow(selected, isAdmin, interaction.user.id)],
      });
    } catch (err) {
      console.error('❌ Error updating /help dropdown:', err);
    }
    return;
  }

  // Component interactions: equip / sell / trade / shop / giveaway handlers.
  // Each one is wrapped in its own try/catch so a failure in one handler can
  // never break the others (previously an error in any handler aborted the
  // whole block and made every button/menu unresponsive).
  if (interaction.isMessageComponent()) {
    // Maintenance check for components
    const blocked = await isMaintenanceBlocked(
      interaction.user.id,
      interaction.channelId,
      interaction.memberPermissions,
      interaction.guild,
      interaction.customId
    );
    if (blocked) {
      return interaction.reply({ content: getMaintenanceMessage(interaction.user.id), flags: 64 }).catch(() => { });
    }

    // Cegah user spam klik tombol/menu (cooldown 1.5 detik)
    const btnCdError = checkCooldown(interaction.user.id, 'component_interaction', 1.5);
    if (btnCdError) {
      return interaction.reply({ content: T(interaction.user.id, 'common.clickTooFast'), flags: 64 }).catch(() => { });
    }

    for (const name of ['equip', 'sell', 'trade', 'shop', 'giveaway', 'buy', 'bomber', 'customrole', 'panel', 'wordle', 'language', 'promote', 'restore', 'reward']) {
      const cmd = client.commands.get(name);
      if (!cmd?.handleComponent) continue;
      try {
        const handled = await cmd.handleComponent(interaction);
        if (handled) return;
      } catch (err) {
        console.error(`❌ Error in ${name} component handler:`, err);
      }
    }
  }

  // Modal submits (Lunethle word guess). Routed before chat-input handling.
  if (interaction.isModalSubmit()) {
    const wordleCmd = client.commands.get('wordle');
    if (wordleCmd?.handleModal) {
      try {
        if (await wordleCmd.handleModal(interaction)) return;
      } catch (err) {
        console.error('❌ Error in wordle modal handler:', err);
      }
    }
    return;
  }

  if (interaction.isAutocomplete()) {
    const command = client.commands.get(interaction.commandName);
    if (command?.autocomplete) {
      try {
        await command.autocomplete(interaction);
      } catch (err) {
        console.error(`❌ Error in autocomplete /${interaction.commandName}:`, err);
      }
    }
    return;
  }

  if (!interaction.isChatInputCommand()) return;

  const command = client.commands.get(interaction.commandName);
  if (!command) return;

  // Maintenance check for slash commands
  const isBlocked = await isMaintenanceBlocked(
    interaction.user.id,
    interaction.channelId,
    interaction.memberPermissions,
    interaction.guild,
    interaction.commandName
  );
  if (isBlocked) {
    return interaction.reply({ content: getMaintenanceMessage(interaction.user.id), flags: 64 }).catch(() => { });
  }

  // Cegah spam slash command (cooldown 3 detik)
  const cdError = checkCooldown(interaction.user.id, command.data.name, 3);
  if (cdError) {
    return interaction.reply({ content: cdError, flags: 64 }).catch(() => { });
  }

  // On a brand-new player's first slash command, greet them with a tutorial.
  // (/start already shows the guide itself, so it's exempt.) New players are
  // also forced through /start so the language picker + role grant run first.
  try {
    const mightBeNew = interaction.commandName !== 'start';
    if (mightBeNew) {
      if (!(await userExists(interaction.user.id))) {
        return interaction.reply({ content: T(interaction.user.id, 'welcome.mustStart'), flags: 64 }).catch(() => { });
      }
    }
  } catch (e) {
    // If onboarding check fails, just run the command normally.
  }

  try {
    await command.execute(interaction);
  } catch (err) {
    console.error(`❌ Error in command /${interaction.commandName}:`, err);

    // The interaction might already be "dead" (expired / unknown) if the response was too slow.
    // If so, don't try to reply again — just log it so the bot doesn't crash.
    const isDeadInteraction = err?.code === 10062 || err?.code === 40060;
    if (isDeadInteraction) {
      console.warn('⚠️ Interaction is no longer valid (possibly slow connection / late response), skipped.');
      return;
    }

    try {
      const reply = { content: T(interaction.user.id, 'common.commandError'), flags: 64 };
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(reply);
      } else {
        await interaction.reply(reply);
      }
    } catch (followUpErr) {
      console.error('⚠️ Failed to send error message to user:', followUpErr);
    }
  }
});

// Prefix command handler (e.g. "lunecoin", "lucoinflip 100 heads").
// Runs alongside slash commands, using the same commands via prefixAdapter.
// By default there are 2 prefixes running together: "lune" (main) and "lu" (short) — see config.js.
// If an admin has set a custom prefix via "/prefix", only that custom prefix is active in that server.
client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot) return;
  if (message.author?.id) await ensureUserLang(message.author.id);

  // Streak: real-time WIB heartbeat on every chat (any channel). Sends the
  // "streak day" message to the streak channel at most once per user per day.
  const { heartbeatIfActive, sendStreakMessage, syncMilestoneRoles, stripAllMilestoneRoles, getReminderChannel, wibDateStr, buildRestoreRow } = require('./streakService');
  const { getStreakSetting, setStreakSetting } = require('./database');
  const streakRes = await heartbeatIfActive(message.author.id, message.guild?.id).catch((e) => {
    console.error('[STREAK] heartbeatIfActive threw:', e?.message || e);
    return null;
  });
  if (streakRes && streakRes.expired && streakRes.shouldNotify) {
    try {
      const channel = await getReminderChannel(client, streakRes.row.guildId);
      if (channel) {
        const cost = config.streak?.restoreCost || 5000;
        await channel.send({
          content: T(message.author.id, 'streak.expired', {
            user: message.author.id,
            days: streakRes.streak,
            cost: fmtNum(message.author.id, cost),
            coin: config.currencyName,
          }),
          components: [buildRestoreRow(message.author.id)],
        });
      }
      if (message.member) await stripAllMilestoneRoles(message.member, config);
    } catch (err) {
      console.error('[STREAK] streak expiry notice failed:', err.message);
    }
  } else if (streakRes && streakRes.frozenPending) {
    // User frozen masih chat — ingatkan bahwa streak-nya hangus tapi bisa ditebus.
    // Streak channel 1x/hari biar nggak spam tiap pesan.
    try {
      const now = wibDateStr();
      const key = `frozen_notice:${message.author.id}`;
      const last = await getStreakSetting(key);
      if (last !== now) {
        await setStreakSetting(key, now);
        const channel = await getReminderChannel(client, streakRes.row.guildId);
        if (channel) {
          const cost = config.streak?.restoreCost || 5000;
          await channel.send({
            content: T(message.author.id, 'streak.frozenPending', {
              user: message.author.id,
              days: streakRes.streak,
              cost: fmtNum(message.author.id, cost),
              coin: config.currencyName,
            }),
            components: [buildRestoreRow(message.author.id)],
          });
        }
      }
    } catch (err) {
      console.error('[STREAK] frozen notice failed:', err.message);
    }
  } else if (streakRes && streakRes.counted && streakRes.shouldNotify) {
    try {
      await sendStreakMessage(client, streakRes.row.guildId, message.author.id, streakRes.streak);
      if (message.member) await syncMilestoneRoles(message.member, streakRes.streak, config);
    } catch (err) {
      console.error('[STREAK] sendStreakMessage failed:', err.message);
    }
  }

  const activePrefixes = await getActivePrefixes(message.guild?.id, config.prefix, config.prefixAliases);
  // Always include 'lu' as a fallback prefix if the guild doesn't explicitly ban it, OR wait — if activePrefixes is custom, keep 'lu' only when default. Actually user asked "asalkan dia itu lu lalu sesuai dengan command yang ada itu harus work", so ensure 'lu' and activePrefixes both work seamlessly!
  const candidatePrefixes = [...new Set([...activePrefixes, ...(config.prefixAliases || []), config.prefix])].sort((a, b) => b.length - a.length);
  const matched = matchPrefixCommand(message.content, candidatePrefixes, client.commands);
  if (!matched) {
    const { handleAiMessage } = require('./aiService');
    await handleAiMessage(message, client).catch((err) => {
      console.error('[AI] handleAiMessage error:', err?.message || err);
    });
    return;
  }

  const { matchedPrefix, commandName, restArgs, gamblingInfo, command } = matched;

  // New players must finish /start (language pick + role) before anything else.
  if (commandName !== 'start' && !(await userExists(message.author.id))) {
    return message.reply(T(message.author.id, 'welcome.mustStart')).catch(() => { });
  }

  if (gamblingInfo) {
    const fakeInteraction = buildFakeInteraction(message, command);
    await command.execute(fakeInteraction);
    return;
  }

  // Maintenance check for prefix commands
  const isPrefixBlocked = await isMaintenanceBlocked(
    message.author.id,
    message.channel?.id,
    message.member?.permissions,
    message.guild,
    command.data.name
  );
  if (isPrefixBlocked) {
    return message.reply({ content: getMaintenanceMessage(message.author.id) }).catch(() => { });
  }

  // Cegah spam prefix command (cooldown 3 detik)
  const cdError = checkCooldown(message.author.id, command.data.name, 3);
  if (cdError) {
    return message.reply({ content: cdError }).catch(() => { });
  }

  if (!hasRequiredPermission(message, command)) {
    await message.reply(T(message.author.id, 'common.noPermission')).catch(() => { });
    return;
  }

  try {
    const fakeInteraction = buildFakeInteraction(message, command, restArgs);
    await command.execute(fakeInteraction);
  } catch (err) {
    // Argument validation errors (from prefixAdapter) are sent back as-is to the user.
    if (err instanceof Error && (err.message.startsWith('❌') || err.message.startsWith('<:cannot:') || err.message.startsWith(':cannot:'))) {
      await message.reply(err.message).catch(() => { });
      return;
    }
    console.error(`❌ Error in prefix command ${matchedPrefix}${commandName}:`, err);
    await message.reply(T(message.author.id, 'common.commandError')).catch(() => { });
  }

});

// Start the status page web server first (Render requires an open HTTP port),
// then log the bot in.
const { startHttpServer } = require('./httpServer');
startHttpServer()
  .then(() => {
    const token = process.env.DISCORD_TOKEN;
    console.log(`🔑 Token present: ${!!token} (length: ${token?.length || 0})`);
    if (!token) {
      console.error('❌ DISCORD_TOKEN is missing! Bot cannot connect.');
      return;
    }
    // Watchdog: if the gateway never becomes ready, say so loudly instead of
    // leaving "The application did not respond" with no clue in the logs.
    const readyWatchdog = setTimeout(() => {
      if (client.isReady()) return;
      console.error(
        '❌ Bot NOT connected to Discord after 60s. Check: (1) Server Members + ' +
        'Message Content intents enabled in the Developer Portal, (2) token valid/not reset, ' +
        '(3) outbound WebSocket allowed by the host.'
      );
      console.error(`   ws status: ${client.ws.status} · ping: ${client.ws.ping}`);
    }, 60_000);
    readyWatchdog.unref();
    client.once(Events.ClientReady, () => clearTimeout(readyWatchdog));
    return client.login(token);
  })
  .catch((err) => {
    console.error('❌ Failed to start web server or login:', err.message);
    const token = process.env.DISCORD_TOKEN;
    console.log(`🔑 Retry login - Token present: ${!!token} (length: ${token?.length || 0})`);
    client.login(token).catch((loginErr) => {
      console.error('❌ Login retry also failed:', loginErr.message);
    });
  });
