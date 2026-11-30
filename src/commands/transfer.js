const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { getUser, updateBalance, incrementQuest } = require('../database');
const config = require('../config');
const { tSync: T, fmtNum } = require('../i18n');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('transfer')
    .setDescription('Transfer coins from your balance to another member')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('The member you want to transfer coins to').setRequired(true)
    )
    .addIntegerOption((opt) =>
      opt
        .setName('amount')
        .setDescription('Amount of coins to transfer')
        .setRequired(true)
        .setMinValue(1)
    ),

  aliases: ['pay', 'tf', 'send', 'kirim'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const target = interaction.options.getUser('user');
    const amount = interaction.options.getInteger('amount');

    if (!target) {
      return interaction.reply({ content: T(uid, 'transfer.invalidUser'), flags: 64 });
    }
    if (target.id === uid) {
      return interaction.reply({ content: T(uid, 'transfer.self'), flags: 64 });
    }
    if (target.bot) {
      return interaction.reply({ content: T(uid, 'transfer.bot'), flags: 64 });
    }
    if (!amount || amount <= 0) {
      return interaction.reply({ content: T(uid, 'transfer.minAmount'), flags: 64 });
    }

    const sender = await getUser(uid);
    if (sender.balance < amount) {
      return interaction.reply({
        content: T(uid, 'transfer.insufficient', { bal: fmtNum(uid, sender.balance), coin: config.currencyName }),
        flags: 64,
      });
    }

    await updateBalance(uid, -amount);
    await updateBalance(target.id, amount);

    const questProg = await incrementQuest(uid, 'trade');

    const embed = new EmbedBuilder()
      .setColor(0x2ecc71)
      .setTitle(T(uid, 'transfer.title'))
      .setDescription(
        T(uid, 'transfer.desc', {
          sender: interaction.user.username,
          amount: fmtNum(uid, amount),
          coin: config.currencyName,
          target: target.id,
          bal: fmtNum(uid, sender.balance - amount),
        }) +
          (questProg
            ? `\n\n${T(uid, 'work.quest', { label: T(uid, `quest.label.${questProg.type}`), progress: questProg.progress, goal: questProg.goal }).trimEnd()}`
            : '')
      )
      .setFooter({ text: T(uid, 'transfer.footer', { user: target.username }) });

    await interaction.reply({ embeds: [embed] });
  },
};
