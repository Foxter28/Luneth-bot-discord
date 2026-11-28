const { SlashCommandBuilder, PermissionFlagsBits, ChannelType } = require('discord.js');

const ACTIVITY_URL = process.env.ACTIVITY_URL || `${process.env.RENDER_EXTERNAL_URL || 'https://discord-economy-bot-3yyt.onrender.com'}/activity`;

module.exports = {
  data: new SlashCommandBuilder()
    .setName('activity')
    .setDescription('🎮 Luneth Arcade — manage Discord Activity sessions')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('[ADMIN] Create an Activity invite for a voice channel')
        .addStringOption((opt) =>
          opt
            .setName('game')
            .setDescription('Game to pre-select in the lobby (default: lobby)')
            .addChoices(
              { name: 'Lobby (choose in activity)', value: 'lobby' },
              { name: 'Slot Mini', value: 'slots' },
              { name: 'Coin Flip', value: 'coinflip' },
              { name: 'Mines', value: 'mines' },
              { name: 'RPG Quest', value: 'rpg' }
            )
        )
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Voice channel to launch the activity in (default: your current voice)')
            .addChannelTypes(ChannelType.GuildVoice)
            .setRequired(false)
        )
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  aliases: ['arcade', 'activity'],

  async execute(interaction) {
    if (!interaction.guild) {
      return interaction.reply({ content: '❌ Command ini hanya bisa digunakan di server.', flags: 64 });
    }

    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({ content: '❌ Hanya administrator yang dapat menggunakan command ini.', flags: 64 });
    }

    const voiceChannel =
      (interaction.options?.getChannel ? interaction.options.getChannel('channel') : null) ||
      interaction.member?.voice?.channel;

    if (!voiceChannel || voiceChannel.type !== ChannelType.GuildVoice) {
      return interaction.reply({
        content: '❌ Kamu harus berada di voice channel atau menentukan channel voice tujuan.',
        flags: 64,
      });
    }

    // Future phases will call the Activity invite endpoint here.
    // Phase 0 only returns the configured Activity URL so the portal setup can be verified.
    return interaction.reply({
      content: `🌙 **Luneth Arcade**\n\nActivity URL:\n\`${ACTIVITY_URL}\`\n\nVoice target: <#${voiceChannel.id}>\n\n> *Phase 0: Activity invite creation will be implemented next.*`,
      flags: 64,
    });
  },
};
