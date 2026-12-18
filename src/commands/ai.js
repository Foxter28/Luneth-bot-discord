const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder } = require('discord.js');
const { loadAiSettings, getAiSettings, saveAiSettings, setChannelDisabled } = require('../aiService');
const { tSync: T } = require('../i18n');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ai')
    .setDescription('[ADMIN] Atur status & channel aktif Luneth AI')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((sub) =>
      sub
        .setName('off')
        .setDescription('Matikan AI di channel/voice tertentu (agar tidak menyaut saat di-tag)')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Channel teks atau voice tujuan (default: channel ini)')
            .addChannelTypes(
              ChannelType.GuildText,
              ChannelType.GuildAnnouncement,
              ChannelType.GuildVoice,
              ChannelType.GuildForum,
              ChannelType.PublicThread,
              ChannelType.PrivateThread
            )
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('on')
        .setDescription('Aktifkan kembali AI di channel/voice tertentu')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Channel teks atau voice tujuan (default: channel ini)')
            .addChannelTypes(
              ChannelType.GuildText,
              ChannelType.GuildAnnouncement,
              ChannelType.GuildVoice,
              ChannelType.GuildForum,
              ChannelType.PublicThread,
              ChannelType.PrivateThread
            )
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('status')
        .setDescription('Nyalakan atau matikan AI Luneth secara global di seluruh server')
        .addStringOption((opt) =>
          opt
            .setName('state')
            .setDescription('Pilih on atau off')
            .setRequired(true)
            .addChoices({ name: 'on (Aktif)', value: 'on' }, { name: 'off (Mati)', value: 'off' })
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('setchannel')
        .setDescription('Atur channel khusus di mana Luneth baca & balas semua pesan tanpa perlu di-tag')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Channel yang ingin dijadikan ruang ngobrol bebas Luneth')
            .setRequired(true)
            .addChannelTypes(ChannelType.GuildText)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('clearchannel')
        .setDescription('Hapus channel bebas tag Luneth (kembali ke mode tag saja)')
    )
    .addSubcommand((sub) =>
      sub.setName('list').setDescription('Lihat status AI & daftar channel yang dimatikan')
    ),
  aliases: ['ai'],

  async execute(interaction) {
    const uid = interaction.user.id;
    if (!interaction.guild) {
      return interaction.reply({ content: T(uid, 'common.serverOnly'), flags: 64 });
    }
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({ content: T(uid, 'common.adminOnly'), flags: 64 });
    }

    await loadAiSettings();
    const sub = interaction.options.getSubcommand(false) || 'list';

    if (sub === 'off' || sub === 'on') {
      const target = interaction.options.getChannel('channel') || interaction.channel;
      if (!target) {
        return interaction.reply({ content: T(uid, 'ai.noChannel'), flags: 64 });
      }
      const isOff = sub === 'off';
      await setChannelDisabled(target.id, isOff);
      return interaction.reply({
        content: T(uid, isOff ? 'ai.channelOff' : 'ai.channelOn', { channel: target.id }),
        flags: 64,
      });
    }

    if (sub === 'setchannel') {
      const target = interaction.options.getChannel('channel');
      if (!target) {
        return interaction.reply({ content: T(uid, 'ai.noChannel'), flags: 64 });
      }
      await saveAiSettings({ freeChatChannelId: target.id });
      return interaction.reply({
        content: T(uid, 'ai.freeChatSet', { channel: target.id }),
        flags: 64,
      });
    }

    if (sub === 'clearchannel') {
      await saveAiSettings({ freeChatChannelId: '' });
      return interaction.reply({
        content: T(uid, 'ai.freeChatCleared'),
        flags: 64,
      });
    }

    if (sub === 'status') {
      const state = String(interaction.options.getString('state') || '').toLowerCase();
      if (state !== 'on' && state !== 'off') {
        return interaction.reply({ content: T(uid, 'ai.invalidState'), flags: 64 });
      }
      await saveAiSettings({ enabled: state === 'on' });
      return interaction.reply({
        content: T(uid, state === 'on' ? 'ai.globalOn' : 'ai.globalOff'),
        flags: 64,
      });
    }

    // list
    const cfg = getAiSettings();
    const disabledText = cfg.disabledChannels.length
      ? cfg.disabledChannels.map((id) => `• <#${id}>`).join('\n')
      : T(uid, 'ai.noneDisabled');

    const freeChatText = cfg.freeChatChannelId
      ? `<#${cfg.freeChatChannelId}>`
      : T(uid, 'ai.freeChatNone');

    const embed = new EmbedBuilder()
      .setColor(cfg.enabled ? 0x2dd4bf : 0xf87171)
      .setTitle(T(uid, 'ai.listTitle'))
      .setDescription(
        T(uid, 'ai.listDesc', {
          status: cfg.enabled ? '🟢 ON' : '🔴 OFF',
          model: cfg.model,
          cooldown: cfg.cooldownSeconds,
          guard: cfg.ignoreEveryoneHere ? 'ON' : 'OFF',
          freechat: freeChatText,
          channels: disabledText,
        })
      );

    return interaction.reply({ embeds: [embed], flags: 64 });
  },
};
