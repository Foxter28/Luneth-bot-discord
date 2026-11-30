const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { setGuildPrefix } = require('../database');
const { tSync: T } = require('../i18n');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('prefix')
    .setDescription('[Admin] Change the text command prefix for this server')
    .addStringOption((opt) =>
      opt.setName('symbol').setDescription('New prefix, e.g. $ or !').setRequired(true)
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  aliases: ['awalan'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const newPrefix = interaction.options.getString('symbol');

    if (!interaction.guild) {
      return interaction.reply({ content: T(uid, 'prefix.serverOnly'), flags: 64 });
    }
    if (!newPrefix || newPrefix.includes(' ') || newPrefix.length > 5) {
      return interaction.reply({ content: T(uid, 'prefix.invalid'), flags: 64 });
    }

    await setGuildPrefix(interaction.guild.id, newPrefix);
    await interaction.reply(T(uid, 'prefix.success', { prefix: newPrefix }));
  },
};
