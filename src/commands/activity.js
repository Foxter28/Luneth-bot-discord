const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  EmbedBuilder,
  REST,
  Routes,
} = require('discord.js');
const { tSync: T } = require('../i18n');

const GAME_EMOJI = {
  lobby: '🏠',
  slots: '🎰',
  coinflip: '🪙',
  mines: '💣',
  rpg: '⚔️',
};

const GAME_LABEL = {
  lobby: 'Lobby (pilih di dalam Activity)',
  slots: 'Slot Mini',
  coinflip: 'Coin Flip',
  mines: 'Mines',
  rpg: 'RPG Quest',
};

const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);

// The Activity app can be a different application from the bot itself
// (the bot only creates the invite; the embedded app is what launches).
// Official production bot/app: "Foxter's" = 1347890424919887892.
// ACTIVITY_APP_ID lets Render override it, but we never depend on the local .env.
const ACTIVITY_APP_ID = process.env.ACTIVITY_APP_ID || '1347890424919887892';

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
    const uid = interaction.user.id;
    if (!interaction.guild) {
      return interaction.reply({ content: T(uid, 'common.serverOnly'), flags: 64 });
    }

    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({ content: T(uid, 'common.adminOnly'), flags: 64 });
    }

    const voiceChannel =
      (interaction.options?.getChannel ? interaction.options.getChannel('channel') : null) ||
      interaction.member?.voice?.channel;

    if (!voiceChannel || voiceChannel.type !== ChannelType.GuildVoice) {
      return interaction.reply({ content: T(uid, 'activity.noVoice'), flags: 64 });
    }

    const game = interaction.options?.getString ? interaction.options.getString('game') || 'lobby' : 'lobby';

    if (!process.env.CLIENT_ID || !process.env.DISCORD_TOKEN) {
      return interaction.reply({ content: T(uid, 'activity.missingEnv'), flags: 64 });
    }

    try {
      const currentApp = await rest.get(Routes.oauth2CurrentApplication());
      const botAppId = currentApp?.id;
      if (botAppId !== process.env.CLIENT_ID && botAppId !== ACTIVITY_APP_ID) {
        return interaction.reply({
          content:
            `❌ **Token bot tidak cocok dengan CLIENT_ID maupun ACTIVITY_APP_ID!**\n\n` +
            `- Token bot milik aplikasi: \`${botAppId}\`\n` +
            `- CLIENT_ID: \`${process.env.CLIENT_ID}\`\n` +
            `- ACTIVITY_APP_ID: \`${ACTIVITY_APP_ID}\`\n\n` +
            `Samakan konfigurasinya dulu.`,
          flags: 64,
        });
      }

      const invite = await rest.post(Routes.channelInvites(voiceChannel.id), {
        body: {
          target_type: 2,
          target_application_id: ACTIVITY_APP_ID,
          max_age: 0,
        },
      });

      const inviteUrl = `https://discord.gg/${invite.code}`;

      const embed = new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle('🎮 Luneth Arcade')
        .setDescription(
          T(uid, 'activity.created', {
            channel: voiceChannel.id,
            emoji: GAME_EMOJI[game] || '🎮',
            label: GAME_LABEL[game] || game,
            url: inviteUrl,
          })
        )
        .setFooter({ text: 'Luneth Arcade' })
        .setTimestamp();

      return interaction.reply({ embeds: [embed] });
    } catch (err) {
      const detail = err?.message || String(err);
      console.error('❌ Failed to create Activity invite:', detail);
      return interaction.reply({
        content: T(uid, 'activity.failed', { detail }),
        flags: 64,
      });
    }
  },
};
