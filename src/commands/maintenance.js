const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require('discord.js');
const { getSetting, setSetting } = require('../database');
const config = require('../config');
const { tSync: T } = require('../i18n');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('maintenance')
    .setDescription('Toggle maintenance mode on or off (Admin only)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption((opt) =>
      opt
        .setName('status')
        .setDescription('Turn maintenance on or off')
        .setRequired(false)
        .addChoices(
          { name: '🟢 OFF (Normal / Public)', value: 'off' },
          { name: '🔴 ON (Maintenance Mode)', value: 'on' }
        )
    ),
  aliases: ['maint', 'mt'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const isGuildOwner = interaction.guild && interaction.guild.ownerId === uid;
    const isAdmin = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) || isGuildOwner;

    if (!isAdmin) {
      return interaction.reply({ content: T(uid, 'maint.noAdmin'), flags: 64 });
    }

    const currentStatus = (await getSetting('maintenance_mode', 'off')) === 'on';
    const chosenStatus = (interaction.options.getString('status') || '').toLowerCase().trim();

    if (!chosenStatus) {
      const embed = new EmbedBuilder()
        .setTitle(T(uid, 'maint.statusTitle'))
        .setColor(currentStatus ? 0xe74c3c : 0x2ecc71)
        .setDescription(
          T(uid, 'maint.statusDesc', {
            status: currentStatus ? T(uid, 'maint.active') : T(uid, 'maint.inactive'),
            channel: config.maintenance.allowedChannelId,
          })
        );
      return interaction.reply({ embeds: [embed], flags: 64 });
    }

    const newMode = ['on', 'aktif', 'true', '1'].includes(chosenStatus) ? 'on' : 'off';
    await setSetting('maintenance_mode', newMode);

    const embed = new EmbedBuilder()
      .setTitle(T(uid, 'maint.updatedTitle'))
      .setColor(newMode === 'on' ? 0xe74c3c : 0x2ecc71)
      .setDescription(
        newMode === 'on'
          ? T(uid, 'maint.enabledDesc', { channel: config.maintenance.allowedChannelId })
          : T(uid, 'maint.disabledDesc')
      );

    return interaction.reply({ embeds: [embed] });
  },
};
