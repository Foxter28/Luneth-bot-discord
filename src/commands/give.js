const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { updateBalance } = require('../database');
const config = require('../config');
const { tSync: T, fmtNum } = require('../i18n');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('give')
    .setDescription('[Admin] Give coins to a user')
    .addUserOption((opt) => opt.setName('user').setDescription('Target user').setRequired(true))
    .addIntegerOption((opt) => opt.setName('amount').setDescription('Amount of coins').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  aliases: ['beri', 'addcoin'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const target = interaction.options.getUser('user');
    const amount = interaction.options.getInteger('amount');

    if (!target) {
      return interaction.reply({ content: T(uid, 'transfer.invalidUser'), flags: 64 });
    }
    if (!amount || amount <= 0) {
      return interaction.reply({ content: T(uid, 'transfer.minAmount'), flags: 64 });
    }

    await updateBalance(target.id, amount);
    await interaction.reply(
      T(uid, 'give.success', {
        amount: fmtNum(uid, amount),
        coin: config.currencyName,
        user: target.username,
      })
    );
  },
};
