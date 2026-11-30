const { SlashCommandBuilder } = require('discord.js');
const { getUser } = require('../database');
const config = require('../config');
const { tSync: T, fmtNum } = require('../i18n');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('coin')
    .setDescription("Check your balance or someone else's")
    .addUserOption((opt) => opt.setName('user').setDescription('The user to check').setRequired(false)),

  aliases: ['cash', 'coin', 'c', 'balance', 'bal', 'duit', 'uang'],

  async execute(interaction) {
    const target = interaction.options.getUser('user') || interaction.user;
    const user = await getUser(target.id);
    await interaction.reply(
      T(interaction.user.id, 'coin.balance', {
        symbol: config.currencySymbol,
        user: target.username,
        balance: fmtNum(interaction.user.id, user.balance),
        coin: config.currencyName,
      })
    );
  },
};
