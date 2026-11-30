const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
} = require('discord.js');
const { getUser, updateBalance, setCustomRole } = require('../database');
const config = require('../config');
const { tSync: T, fmtNum } = require('../i18n');

// Helper to validate and normalize hex colors (#RRGGBB or RRGGBB)
function isValidHex(hex) {
  return /^#?[0-9A-Fa-f]{6}$/.test(hex);
}

function normalizeHex(hex) {
  return hex.startsWith('#') ? hex : `#${hex}`;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('customrole')
    .setDescription('Order a custom server role (Gradient/Solid) created by Server Staff')
    .addSubcommand((sub) =>
      sub
        .setName('buy')
        .setDescription(`Order a custom role (${config.specialRoles?.customRolePrice || 250000} coins)`)
        .addStringOption((opt) =>
          opt.setName('name').setDescription('Desired role name').setRequired(true).setMaxLength(50)
        )
        .addStringOption((opt) =>
          opt.setName('color1').setDescription('First hex color code (e.g. #FF007F)').setRequired(true)
        )
        .addStringOption((opt) =>
          opt.setName('color2').setDescription('Second hex color code / gradient (e.g. #00F5D4)').setRequired(true)
        )
    ),
  aliases: ['buycustomrole', 'crole'],

  async execute(interaction) {
    const userId = interaction.user.id;
    if (!interaction.guild) {
      return interaction.reply({ content: T(userId, 'common.serverOnly'), flags: 64 });
    }

    const guild = interaction.guild;
    const price = config.specialRoles?.customRolePrice || 250000;
    const staffChannelId = config.specialRoles?.staffNotificationChannelId || '1546040608173465680';
    const originalChannelId = interaction.channelId;

    const roleName = interaction.options.getString('name')?.trim() || '';
    const rawColor1 = interaction.options.getString('color1')?.trim() || '';
    const rawColor2 = interaction.options.getString('color2')?.trim() || '';

    if (!roleName || !rawColor1 || !rawColor2) {
      return interaction.reply({ content: T(userId, 'customrole.invalidFormat'), flags: 64 });
    }

    if (!isValidHex(rawColor1) || !isValidHex(rawColor2)) {
      return interaction.reply({ content: T(userId, 'customrole.invalidHex'), flags: 64 });
    }

    const hex1 = normalizeHex(rawColor1);
    const hex2 = normalizeHex(rawColor2);

    const user = await getUser(userId);
    if (user.balance < price) {
      return interaction.reply({
        content: T(userId, 'customrole.insufficient', {
          price: fmtNum(userId, price),
          bal: fmtNum(userId, user.balance),
          coin: config.currencyName,
        }),
        flags: 64,
      });
    }

    await interaction.deferReply();
    await updateBalance(userId, -price);

    try {
      const staffChannel = await guild.channels.fetch(staffChannelId).catch(() => null);
      if (staffChannel) {
        const staffEmbed = new EmbedBuilder()
          .setTitle('📥 NEW CUSTOM ROLE ORDER')
          .setColor(hex1)
          .setDescription(
            `A member has purchased a **Custom Role** and is awaiting manual creation by Staff/Owner!\n\n` +
              `👤 **Buyer:** <@${userId}> (\`${interaction.user.tag}\` | \`${userId}\`)\n` +
              `🏷️ **Role Name:** **${roleName}**\n` +
              `🎨 **Color 1:** \`${hex1}\`\n` +
              `🎨 **Color 2 (Gradient):** \`${hex2}\`\n` +
              `📍 **Ordered in Channel:** <#${originalChannelId}>\n` +
              `💰 **Payment Status:** ✅ **${price.toLocaleString()} ${config.currencyName} (Paid)**\n\n` +
              `*Staff: Once you have created and assigned the role, click the **Accept & Notify** button below!*`
          )
          .setThumbnail(interaction.user.displayAvatarURL())
          .setTimestamp();

        const safeRoleName = roleName.slice(0, 30).replace(/[:|]/g, '');
        const acceptBtn = new ButtonBuilder()
          .setCustomId(`customrole_accept:${userId}:${originalChannelId}:${encodeURIComponent(safeRoleName)}`)
          .setLabel('✅ Accept & Notify Member')
          .setStyle(ButtonStyle.Success);

        const row = new ActionRowBuilder().addComponents(acceptBtn);

        await staffChannel.send({
          content: `🔔 **Staff Alert:** @here Custom role order from <@${userId}>!`,
          embeds: [staffEmbed],
          components: [row],
        });
      }
    } catch (err) {
      console.error('❌ Error sending notification to staff channel:', err);
    }

    await setCustomRole(userId, guild.id, 'PENDING_STAFF', roleName, `${hex1}|${hex2}`);

    const userEmbed = new EmbedBuilder()
      .setTitle(T(userId, 'customrole.submittedTitle'))
      .setColor(hex1)
      .setDescription(
        T(userId, 'customrole.submittedDesc', {
          name: roleName,
          c1: hex1,
          c2: hex2,
          price: fmtNum(userId, price),
          coin: config.currencyName,
        })
      )
      .setFooter({ text: T(userId, 'customrole.remaining', { bal: fmtNum(userId, user.balance - price), coin: config.currencyName }) });

    return interaction.editReply({ embeds: [userEmbed] });
  },

  async handleComponent(interaction) {
    if (!interaction.isButton() || !interaction.customId.startsWith('customrole_accept:')) {
      return false;
    }

    const staffId = interaction.user.id;
    const isGuildOwner = interaction.guild && interaction.guild.ownerId === staffId;
    const isStaff = interaction.memberPermissions?.has(PermissionFlagsBits.ManageRoles) ||
                    interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ||
                    isGuildOwner;

    if (!isStaff) {
      await interaction.reply({ content: T(staffId, 'customrole.staffOnly'), flags: 64 });
      return true;
    }

    const parts = interaction.customId.split(':');
    const buyerId = parts[1];
    const originalChannelId = parts[2];
    const roleName = decodeURIComponent(parts[3] || 'Custom Role');

    try {
      const targetChannel = await interaction.guild.channels.fetch(originalChannelId).catch(() => null);
      if (targetChannel) {
        const notifyEmbed = new EmbedBuilder()
          .setTitle(T(buyerId, 'customrole.readyTitle'))
          .setColor(0x2ecc71)
          .setDescription(T(buyerId, 'customrole.readyDesc', { buyer: buyerId, name: roleName, staff: staffId }))
          .setTimestamp();

        await targetChannel.send({
          content: T(buyerId, 'customrole.readyPing', { buyer: buyerId }),
          embeds: [notifyEmbed],
        });
      }
    } catch (err) {
      console.error('❌ Failed to send notification to buyer channel:', err);
    }

    const oldEmbed = interaction.message.embeds[0];
    const updatedEmbed = EmbedBuilder.from(oldEmbed)
      .setColor(0x2ecc71)
      .setDescription(
        oldEmbed.description + `\n\n✅ **ACCEPTED & COMPLETED** by <@${staffId}> at <t:${Math.floor(Date.now() / 1000)}:R>`
      );

    const disabledBtn = new ButtonBuilder()
      .setCustomId('customrole_done')
      .setLabel(T(staffId, 'customrole.completedBtn', { user: interaction.user.username }))
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true);

    await interaction.update({
      embeds: [updatedEmbed],
      components: [new ActionRowBuilder().addComponents(disabledBtn)],
    });

    return true;
  },
};
