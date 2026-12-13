const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { getStreakSetting, setStreakSetting } = require('../database');
const { tSync: T, fmtNum } = require('../i18n');
const config = require('../config');

const SETTING_KEY = (guildId) => `reminder_channel:${guildId}`;

module.exports = {
  data: new SlashCommandBuilder()
    .setName('streak')
    .setDescription('🔥 Streak system — channel & settings')
    .addSubcommand(sub =>
      sub
        .setName('check')
        .setDescription('Cek status streak kamu saat ini (aktif / hangus / jumlah hari)'))
    .addSubcommand(sub =>
      sub
        .setName('setchannel')
        .setDescription('[ADMIN] Set this channel as the streak reminder channel'))
    .addSubcommand(sub =>
      sub
        .setName('channel')
        .setDescription('[ADMIN] Show the current streak reminder channel')),
  aliases: ['streak', 'streaks', 'mystreak'],

  async execute(interaction) {
    const sub = interaction.options.getSubcommand(false);
    const guildId = interaction.guild?.id;
    const userId = interaction.user.id;
    if (!guildId) {
      return interaction.reply({ content: T(userId, 'streak.guildOnly'), flags: 64 });
    }

    // ── /streak check (public member check) ───────────────────────────
    if (sub === 'check' || !sub) {
      const { getStreakUser } = require('../database');
      const { dayDiffWIB, wibDateStr } = require('../streakService');
      const row = await getStreakUser(userId);

      if (!row || !row.last_chat_date) {
        return interaction.reply({
          content: T(userId, 'streak.checkNoRecord'),
          flags: 64,
        });
      }

      const today = wibDateStr();
      const diff = dayDiffWIB(row.last_chat_date, Date.now());
      const isFrozen = row.frozen === 1 || (diff > 1 && row.current_streak > 0);
      const chattedToday = row.last_chat_date === today;

      let statusMsg = '';
      if (isFrozen) {
        statusMsg = T(userId, 'streak.statusExpired', { days: row.current_streak, cost: fmtNum(userId, config.streak?.restoreCost || 5000), coin: config.currencyName });
      } else if (chattedToday) {
        statusMsg = T(userId, 'streak.statusActiveToday', { days: row.current_streak });
      } else if (diff === 1) {
        statusMsg = T(userId, 'streak.statusPendingToday', { days: row.current_streak });
      } else {
        statusMsg = T(userId, 'streak.statusActive', { days: row.current_streak });
      }

      return interaction.reply({
        content: statusMsg,
        flags: 64,
      });
    }

    // Handled if invoked via prefix "lustreak register"
    if (sub === 'register') {
      return interaction.reply({
        content: T(userId, 'streak.regNotNeeded'),
        flags: 64,
      });
    }

    // ── /streak setchannel (admin) ────────────────────────────────────
    if (sub === 'setchannel') {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
        return interaction.reply({ content: T(userId, 'streak.adminOnly'), flags: 64 });
      }
      await setStreakSetting(SETTING_KEY(guildId), interaction.channel.id);
      return interaction.reply({
        content: T(userId, 'streak.setSuccess', { channel: interaction.channel.id }),
      });
    }

    // ── /streak channel (admin) ──────────────────────────────────────
    if (sub === 'channel') {
      const raw = await getStreakSetting(SETTING_KEY(guildId));
      if (!raw) {
        return interaction.reply({
          content: T(userId, 'streak.noChannel'),
          flags: 64,
        });
      }
      return interaction.reply({ content: T(userId, 'streak.channelInfo', { channel: raw }), flags: 64 });
    }

    return interaction.reply({
      content: T(userId, 'streak.autoInfo'),
      flags: 64,
    });
  },
};
