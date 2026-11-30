const { SlashCommandBuilder } = require('discord.js');
const { getUser, updateBalance, setLastDaily, setDailyStreak, setLastDailyDate } = require('../database');
const config = require('../config');
const { tSync: T, fmtNum } = require('../i18n');

const STREAK_DAYS = 7;

function dateKey(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function yesterdayKey() {
  return dateKey(Date.now() - 24 * 60 * 60 * 1000);
}

function buildStreakDisplay(streak) {
  const progress = Math.min(Math.max(streak, 0), STREAK_DAYS);
  const cells = [];
  for (let i = 1; i <= STREAK_DAYS; i++) {
    cells.push(`${i <= progress ? '✔' : '❌'} \`${i}\``);
  }
  return cells.join('   ');
}

module.exports = {
  data: new SlashCommandBuilder().setName('daily').setDescription('Claim your daily reward'),
  aliases: ['harian', 'claim'],
  STREAK_DAYS,

  async execute(interaction) {
    const uid = interaction.user.id;
    const user = await getUser(uid);
    const now = Date.now();
    const cooldown = config.dailyCooldownHours * 60 * 60 * 1000;
    const remaining = user.lastDaily + cooldown - now;

    if (remaining > 0) {
      const hours = Math.floor(remaining / 3600000);
      const minutes = Math.floor((remaining % 3600000) / 60000);
      return interaction.reply(
        T(uid, 'daily.cooldown', {
          hours,
          minutes,
          streak: user.dailyStreak || 0,
          max: STREAK_DAYS,
          display: buildStreakDisplay(user.dailyStreak || 0),
        })
      );
    }

    const today = dateKey(now);
    let streak = user.dailyStreak || 0;

    if (user.lastDailyDate === today) {
      // keep current streak
    } else if (user.lastDailyDate === yesterdayKey()) {
      streak += 1;
    } else {
      streak = 1;
    }

    await updateBalance(uid, config.dailyAmount);

    let bonus = 0;
    let reached = false;
    if (streak >= STREAK_DAYS) {
      reached = true;
      bonus = Math.floor(Math.random() * (150 - 50 + 1)) + 50;
      await updateBalance(uid, bonus);
      streak = 0;
    }

    await setDailyStreak(uid, streak);
    await setLastDailyDate(uid, today);
    await setLastDaily(uid, now);

    const xpGain = Math.floor(Math.random() * 51) + 50;
    const { addXp } = require('../database');
    const { createLevelUpEmbed } = require('../levelHelper');
    const levelResult = await addXp(uid, xpGain);

    const content = reached
      ? T(uid, 'daily.streakComplete', {
          bonus: fmtNum(uid, bonus),
          base: fmtNum(uid, config.dailyAmount),
          coin: config.currencyName,
          xp: xpGain,
          level: levelResult.newLevel,
          display: buildStreakDisplay(STREAK_DAYS),
        })
      : T(uid, 'daily.claimed', {
          amount: fmtNum(uid, config.dailyAmount),
          coin: config.currencyName,
          xp: xpGain,
          level: levelResult.newLevel,
          streak,
          max: STREAK_DAYS,
          display: buildStreakDisplay(streak),
        });

    const replyPayload = { content };
    const levelUp = createLevelUpEmbed(levelResult, uid);
    if (levelUp) {
      replyPayload.embeds = [levelUp.embed];
      if (levelUp.file) replyPayload.files = [levelUp.file];
    }

    return interaction.reply(replyPayload);
  },
};
