const { SlashCommandBuilder } = require('discord.js');
const { getStreakUser, unfreezeStreak, getUser, updateBalance } = require('../database');
const { syncMilestoneRoles, dayDiffWIB } = require('../streakService');
const { tSync: T, fmtNum } = require('../i18n');
const config = require('../config');

// Shared restore logic for the slash command and the reminder button.
// Validates streak state, then deducts coins and unfreezes. Returns { content }.
async function validateAndRestore(interaction) {
  const userId = interaction.user.id;
  const user = await getStreakUser(userId);
  if (!user) {
    return { content: T(userId, 'restore.noRecord') };
  }

  const diff = user.last_chat_date ? dayDiffWIB(user.last_chat_date, Date.now()) : 0;
  const isExpired = user.frozen === 1 || (diff > 1 && user.current_streak > 0);
  if (!isExpired) {
    // Streak masih hidup — beri tahu user berapa hari streak-nya sekarang.
    return { content: T(userId, 'restore.notExpired', { days: user.current_streak }) };
  }

  // Catatan ada tapi streak-nya 0 — tidak ada yang bisa ditebus.
  if (user.current_streak <= 0) {
    return { content: T(userId, 'restore.notFrozen') };
  }

  const cost = config.streak?.restoreCost || 5000;
  return { content: await performRestore(interaction, user, cost) };
}

// Deducts the restore cost and unfreezes the streak (validation already done).
async function performRestore(interaction, user, cost) {
  const userId = interaction.user.id;
  const account = await getUser(userId);
  if (account.balance < cost) {
    return T(userId, 'restore.needCoins', {
      cost: fmtNum(userId, cost),
      coin: config.currencyName,
      bal: fmtNum(userId, account.balance),
    });
  }

  await updateBalance(userId, -cost);
  await unfreezeStreak(userId);

  // Re-grant milestone roles for the restored streak
  const guild = interaction.guild;
  if (guild) {
    try {
      const member = await guild.members.fetch(userId).catch(() => null);
      if (member && !member.user.bot) {
        await syncMilestoneRoles(member, user.current_streak, config);
      }
    } catch (err) {
      console.error('⚠️ Could not sync milestone roles on restore:', err.message);
    }
  }

  return T(userId, 'restore.success', {
    days: user.current_streak,
    cost: fmtNum(userId, cost),
    coin: config.currencyName,
  });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('restore')
    .setDescription('Restore your expired streak for 5,000 coins')
    .addSubcommand(sub =>
      sub.setName('streak').setDescription('Restore your expired streak for 5,000 coins')),
  aliases: ['restore', 'recoverystreak', 'recovery', 'recover'],

  async execute(interaction) {
    const sub = interaction.options?.getSubcommand ? interaction.options.getSubcommand(false) : null;
    const userId = interaction.user.id;
    // Allow /restore, /restore streak, lurestore, lurecoverystreak, lu recovery, etc.
    if (sub && sub !== 'streak') {
      return interaction.reply({ content: T(userId, 'restore.unknown'), flags: 64 });
    }

    const { content } = await validateAndRestore(interaction);
    return interaction.reply({ content });
  },

  // 🔥 Tombol "Pulihkan Streak" pada pesan reminder hangus (streak_restore_btn).
  async handleComponent(interaction) {
    if (!interaction.isButton() || interaction.customId !== 'streak_restore_btn') return false;
    const { content } = await validateAndRestore(interaction);
    return interaction.reply({ content, flags: 64 });
  },
};
