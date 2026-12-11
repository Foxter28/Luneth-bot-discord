const {
  SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
} = require('discord.js');
const {
  createReward, getReward, setRewardMessage, claimReward,
  listActiveRewards, cancelReward, getOrCreateUser, updateBalance,
} = require('../database');
const { tSync: T, fmtNum, ensureUserLang } = require('../i18n');
const config = require('../config');

const CLAIM_ID = 'reward_claim:';
const CANCEL_ID = 'reward_cancel_select';
const MINUTE_MS = 60 * 1000;

function claimRow(userId, rewardId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${CLAIM_ID}${rewardId}`)
      .setLabel(T(userId, 'reward.btnClaim', { n: rewardId }))
      .setStyle(ButtonStyle.Success)
      .setEmoji('🎁')
  );
}

function buildRewardEmbed(userId, reward) {
  const note = reward.note || T(userId, 'reward.defaultNote');
  const expiry = reward.expiresAt
    ? T(userId, 'reward.expiry', { ts: Math.floor(reward.expiresAt / 1000) })
    : T(userId, 'reward.noExpiry');
  return new EmbedBuilder()
    .setColor(0xfaa61a)
    .setTitle(T(userId, 'reward.title'))
    .setDescription(T(userId, 'reward.desc', {
      note,
      amount: fmtNum(userId, reward.amount),
      coin: config.currencyName,
      expiry,
    }))
    .setFooter({ text: T(userId, 'reward.footer', { id: reward.id }) })
    .setTimestamp(reward.createdAt);
}

function buildClaimedRow(userId, rewardId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${CLAIM_ID}${rewardId}`)
      .setLabel(T(userId, 'reward.btnClaimed'))
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('✅')
      .setDisabled(true)
  );
}

// Disable the button on the source message once it expires or is cancelled.
async function disableButtons(interaction, rewardId) {
  try {
    const reward = await getReward(rewardId);
    if (!reward?.messageId || !interaction.channel) return;
    const msg = await interaction.channel.messages.fetch(reward.messageId).catch(() => null);
    if (msg?.components?.length) {
      await msg.edit({ components: [buildClaimedRow(interaction.user.id, rewardId)] }).catch(() => {});
    }
  } catch (err) {
    console.warn('⚠️ Failed to disable reward button:', err.message);
  }
}

function buildCancelRow(rewards, userId) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId('reward_cancel_select')
    .setPlaceholder(T(userId, 'reward.cancelPlaceholder'))
    .addOptions(rewards.slice(0, 25).map((r) => ({
      label: T(userId, 'reward.cancelOption', {
        id: r.id,
        amount: fmtNum(userId, r.amount),
        coin: config.currencyName,
      }),
      value: String(r.id),
      description: (r.note || T(userId, 'reward.defaultNote')).slice(0, 100),
    })));
  return new ActionRowBuilder().addComponents(menu);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('reward')
    .setDescription('Admin: kelola hadiah klaim untuk member')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((sub) =>
      sub.setName('create')
        .setDescription('Buat ucapan + hadiah koin yang bisa di-claim member')
        .addIntegerOption((o) => o.setName('amount').setDescription('Jumlah koin per klaim').setMinValue(1).setRequired(true))
        .addIntegerOption((o) => o.setName('duration').setDescription('Durasi klaim; satuan diatur lewat unit (default 24 jam)').setMinValue(1))
        .addStringOption((o) => o.setName('unit')
          .setDescription('Satuan duration: minutes atau hours (default hours)')
          .addChoices({ name: 'minutes (menit)', value: 'minutes' }, { name: 'hours (jam)', value: 'hours' }))
        .addStringOption((o) => o.setName('message').setDescription('Ucapan pengumuman (opsional)').setMaxLength(1000)))
    .addSubcommand((sub) =>
      sub.setName('cancel')
        .setDescription('Batalkan reward aktif — pilih dari daftar yang tersedia')),
  aliases: ['reward'],

  async execute(interaction) {
    const userId = interaction.user.id;
    const sub = interaction.options.getSubcommand(false);

    if (sub === 'cancel') {
      const rewards = await listActiveRewards();
      if (!rewards.length) {
        return interaction.reply({ content: T(userId, 'reward.cancelEmpty'), flags: 64 });
      }
      return interaction.reply({
        content: T(userId, 'reward.cancelPick'),
        components: [buildCancelRow(rewards, userId)],
        flags: 64,
      });
    }

    if (sub !== 'create') {
      return interaction.reply({ content: T(userId, 'reward.unknown'), flags: 64 });
    }

    const amount = interaction.options.getInteger('amount', true);
    const duration = interaction.options.getInteger('duration') || 24;
    const unit = interaction.options.getString('unit') || 'hours';
    const minutes = unit === 'minutes' ? duration : duration * 60;
    const note = interaction.options.getString('message')?.trim() || null;
    const expiresAt = Date.now() + minutes * MINUTE_MS;

    const reward = await createReward(
      interaction.guildId, interaction.channelId, amount, note, expiresAt, userId
    );

    const sent = await interaction.reply({
      content: T(userId, 'reward.post', { mention: `<@&${config.specialRoles.newbieRoleId}>` }),
      embeds: [buildRewardEmbed(userId, reward)],
      components: [claimRow(userId, reward.id)],
      fetchReply: true,
    });
    await setRewardMessage(reward.id, sent.id);
  },

  async handleComponent(interaction) {
    // Cancel dropdown (admin): guard by customId before touching user.
    if (interaction.isStringSelectMenu?.() && interaction.customId === 'reward_cancel_select') {
      const userId = interaction.user.id;
      await ensureUserLang(userId);
      const rewardId = Number(interaction.values[0]);
      const reward = await getReward(rewardId);
      if (!reward || reward.cancelled) {
        return interaction.reply({ content: T(userId, 'reward.gone'), flags: 64 });
      }
      await cancelReward(rewardId);
      await disableButtons(interaction, rewardId);
      return interaction.reply({
        content: T(userId, 'reward.cancelled', { id: rewardId }),
        flags: 64,
      });
    }

    // Claim button: ignore unrelated buttons before touching interaction.user.
    if (!interaction.isButton?.() || !interaction.customId?.startsWith(CLAIM_ID)) return false;
    const userId = interaction.user.id;
    await ensureUserLang(userId);
    const rewardId = Number(interaction.customId.slice(CLAIM_ID.length));

    const reward = await getReward(rewardId);
    if (!reward) {
      return interaction.reply({ content: T(userId, 'reward.gone'), flags: 64 });
    }
    if (reward.cancelled) {
      return interaction.reply({ content: T(userId, 'reward.cancelledNotice'), flags: 64 });
    }
    if (reward.expiresAt && Date.now() > reward.expiresAt) {
      await disableButtons(interaction, rewardId);
      return interaction.reply({ content: T(userId, 'reward.expired'), flags: 64 });
    }

    // Claim first — DB primary key blocks double claims even under concurrent clicks.
    const claimed = await claimReward(rewardId, userId);
    if (!claimed) {
      return interaction.reply({ content: T(userId, 'reward.already'), flags: 64 });
    }

    // A member who never ran /start is auto-registered and gets the newbie role.
    const { isNew } = await getOrCreateUser(userId);
    let roleNote = '';
    if (isNew) {
      const roleId = config.specialRoles?.newbieRoleId;
      try {
        const member = interaction.member ?? (await interaction.guild?.members.fetch(userId));
        if (roleId && member && !member.roles.cache.has(roleId)) {
          await member.roles.add(roleId, 'Claimed a reward');
        }
        roleNote = `\n${T(userId, 'lang.roleGranted')}`;
      } catch (err) {
        console.warn('⚠️ Failed to grant newbie role on reward claim:', err.message);
        roleNote = `\n${T(userId, 'lang.roleFailed')}`;
      }
    }

    await updateBalance(userId, reward.amount);
    return interaction.reply({
      content: T(userId, 'reward.claimed', {
        amount: fmtNum(userId, reward.amount),
        coin: config.currencyName,
      }) + roleNote,
      flags: 64,
    });
  },
};
