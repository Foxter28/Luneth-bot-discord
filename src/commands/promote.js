const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  GuildMember,
} = require('discord.js');
const { tSync: T } = require('../i18n');

const LIST_BTN_ID = 'promote_list_btn';
const RANDOM_BTN_ID = 'promote_random_btn';
const DEFAULT_EXPIRE_MS = 2 * 60 * 60 * 1000; // 2 jam

// Helper: ambil semua voice channel yang ada user manusianya (bukan bot)
async function getActiveVoiceChannels(guild) {
  const channels = guild.channels.cache.size ? guild.channels.cache : await guild.channels.fetch();
  const out = [];

  for (const c of channels.values()) {
    if (!c || !c.isVoiceBased() || c.type === ChannelType.GuildStageVoice) continue;

    // Hitung member manusia di channel ini
    const humanMembers = c.members ? c.members.filter((m) => !m.user?.bot) : new Map();
    let count = humanMembers.size;

    // Periksa juga voiceStates cache jika members cache kosong
    if (count === 0) {
      for (const vs of guild.voiceStates.cache.values()) {
        if (vs.channelId === c.id && !vs.member?.user?.bot) {
          count++;
          humanMembers.set(vs.member.id, vs.member);
        }
      }
    }

    if (count > 0) {
      const isFull = c.userLimit > 0 && count >= c.userLimit;
      if (!isFull) {
        out.push({ channel: c, members: Array.from(humanMembers.values()) });
      }
    }
  }
  return out;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('promote')
    .setDescription('Voice promotion panel')
    .addSubcommand((sub) =>
      sub
        .setName('voice')
        .setDescription('[ADMIN] Kirim panel promosi voice (List Voice & Random Voice)')
        .addStringOption((opt) =>
          opt.setName('message').setDescription('Pesan kustom ajakan (opsional)').setRequired(false)
        )
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Channel tujuan (opsional, default: channel saat ini)')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false)
        )
        .addIntegerOption((opt) =>
          opt
            .setName('duration')
            .setDescription('Durasi aktif pesan dalam jam sebelum terhapus otomatis (default: 2 jam)')
            .setMinValue(1)
            .setMaxValue(24)
            .setRequired(false)
        )
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  aliases: ['promotevoice', 'promote-voice'],

  async execute(interaction) {
    const uid = interaction.user.id;
    if (!interaction.guild) {
      return interaction.reply({ content: T(uid, 'common.serverOnly'), flags: 64 });
    }

    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({ content: T(uid, 'common.adminOnly'), flags: 64 });
    }

    const targetChannel =
      (interaction.options?.getChannel ? interaction.options.getChannel('channel') : null) || interaction.channel;
    const rawMsg = interaction.options?.getString ? interaction.options.getString('message') : null;
    const customMsg = rawMsg ? rawMsg.replace(/\\n/g, '\n') : null;
    const messageContent = customMsg || T(uid, 'promote.panelDefaultDesc');

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(LIST_BTN_ID)
        .setLabel('List Voice')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(RANDOM_BTN_ID)
        .setLabel('Random Voice')
        .setStyle(ButtonStyle.Success)
    );

    const hours = interaction.options?.getInteger ? interaction.options.getInteger('duration') : null;
    const expireMs = hours ? hours * 60 * 60 * 1000 : DEFAULT_EXPIRE_MS;

    let sentMsg = null;
    if (targetChannel.id === interaction.channelId) {
      sentMsg = await interaction.reply({ content: messageContent, components: [row], fetchReply: true });
    } else {
      sentMsg = await targetChannel.send({ content: messageContent, components: [row] });
      await interaction.reply({ content: T(uid, 'promote.panelSent', { channel: targetChannel.id }), flags: 64 });
    }

    if (sentMsg && typeof sentMsg.delete === 'function') {
      const timer = setTimeout(() => {
        sentMsg.delete().catch(() => {});
      }, expireMs);
      if (typeof timer.unref === 'function') timer.unref();
    }
  },

  async handleComponent(interaction) {
    if (!interaction.isButton()) return false;
    if (interaction.customId !== LIST_BTN_ID && interaction.customId !== RANDOM_BTN_ID) return false;

    const guild = interaction.guild;
    const userId = interaction.user.id;
    if (!guild) {
      await interaction.reply({ content: '❌ Fitur ini hanya bisa digunakan di server.', flags: 64 });
      return true;
    }

    const member =
      interaction.member instanceof GuildMember
        ? interaction.member
        : await guild.members.fetch(userId).catch(() => interaction.member);

    const activeVoices = await getActiveVoiceChannels(guild);

    // ── 1. TOMBOL LIST VOICE ───────────────────────────────────────────
    if (interaction.customId === LIST_BTN_ID) {
      if (activeVoices.length === 0) {
        return interaction.reply({
          content: 'Belum ada voice channel yang terisi oleh member saat ini.',
          flags: 64,
        });
      }

      const lines = activeVoices.map((item, idx) => {
        return `**\`${idx + 1}\`** <#${item.channel.id}> (${item.members.length} orang)`;
      });

      const listEmbed = new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle('Daftar Voice Channel Aktif')
        .setDescription('Silakan klik salah satu channel di bawah untuk bergabung:\n\n' + lines.join('\n'));

      return interaction.reply({
        embeds: [listEmbed],
        flags: 64,
      });
    }

    // ── 2. TOMBOL RANDOM VOICE ───────────────────────────────────────────
    if (interaction.customId === RANDOM_BTN_ID) {
      if (activeVoices.length === 0) {
        return interaction.reply({
          content: '🎙️ Belum ada voice channel yang terisi oleh member saat ini.',
          flags: 64,
        });
      }

      // Ambil voice acak
      const randomItem = activeVoices[Math.floor(Math.random() * activeVoices.length)];
      const targetChannel = randomItem.channel;

      const currentVoiceId = member.voice?.channelId || guild.voiceStates.cache.get(userId)?.channelId;

      // Jika user sudah di dalam voice channel
      if (currentVoiceId) {
        if (currentVoiceId === targetChannel.id) {
          return interaction.reply({
            content: `🎧 Kamu sudah berada di channel **#${targetChannel.name}**!`,
            flags: 64,
          });
        }

        try {
          if (member.voice?.setChannel) {
            await member.voice.setChannel(targetChannel.id);
            return interaction.reply({
              content: `✨ Berhasil dipindah otomatis ke **#${targetChannel.name}**! Selamat mengobrol 🎉`,
              flags: 64,
            });
          }
        } catch {
          // Fallback jika bot tidak punya izin Move Members
          return interaction.reply({
            content: `🎲 Voice acak pilihanmu: <#${targetChannel.id}> — silakan join secara manual!`,
            flags: 64,
          });
        }
      }

      // Jika user belum connect ke voice
      return interaction.reply({
        content: `🎲 Voice acak pilihanmu: <#${targetChannel.id}> — silakan join secara manual!`,
        flags: 64,
      });
    }

    return false;
  },
};
