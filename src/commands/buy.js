const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
} = require('discord.js');
const shopItems = require('../shopItems');
const { getUser, updateBalance, addItem, incrementQuest } = require('../database');
const config = require('../config');
const { resolveItem, normalize, formatSuggestions } = require('../resolveItem');
const { tSync: T, fmtNum } = require('../i18n');

const MAX_DROPDOWN_OPTIONS = 25;

function findItem(query) {
  return resolveItem(query);
}

function statLine(item) {
  if (!item.equip) return '';
  const e = item.equip;
  const parts = [];
  if (e.attack) parts.push(`🗡️+${e.attack}`);
  if (e.defense) parts.push(`🛡️+${e.defense}`);
  if (e.speed) parts.push(`💨+${e.speed}`);
  if (e.crit) parts.push(`💥${e.crit}%`);
  return parts.join(' ');
}

function buildListEmbed(uid = null) {
  const buyable = shopItems.filter((i) => i.category !== 'legendary_craft');
  const itemDesc = buyable
    .slice(0, MAX_DROPDOWN_OPTIONS)
    .map((i) => `${i.emoji} **${i.name}** — ${fmtNum(uid, i.price)} ${config.currencyName} (\`${i.id}\`)`)
    .join('\n');
  const total = buyable.length;
  const extra = total > MAX_DROPDOWN_OPTIONS ? T(uid, 'buy.moreItems', { n: total - MAX_DROPDOWN_OPTIONS }) : '';
  return new EmbedBuilder()
    .setTitle(T(uid, 'buy.listTitle'))
    .setColor(0x9b59b6)
    .setDescription(`${itemDesc}\n\n${extra}`)
    .setFooter({ text: T(uid, 'buy.listFooter') });
}

function buildItemSelect(uid = null) {
  const options = shopItems
    .filter((i) => i.category !== 'legendary_craft')
    .slice(0, MAX_DROPDOWN_OPTIONS)
    .map((i) => ({
      label: `${i.name} — ${fmtNum(uid, i.price)} ${config.currencyName}`.slice(0, 100),
      value: i.id,
      emoji: i.emoji || undefined,
      description: (statLine(i) || i.description || '').slice(0, 100),
    }));
  const menu = new StringSelectMenuBuilder()
    .setCustomId('buy_select')
    .setPlaceholder(T(uid, 'buy.selectPlaceholder'))
    .addOptions(options);
  return new ActionRowBuilder().addComponents(menu);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('buy')
    .setDescription('Buy an item instantly from the shop')
    .addStringOption((opt) =>
      opt.setName('item').setDescription('Item name or ID (e.g. moon_fern). Leave empty to browse.').setRequired(false)
    )
    .addIntegerOption((opt) =>
      opt.setName('quantity').setDescription('Quantity to buy (default 1)').setRequired(false)
    ),
  aliases: ['beli'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const query = (interaction.options.getString('item') || '').trim();
    const qty = Math.max(1, parseInt(interaction.options.getInteger('quantity'), 10) || 1);

    if (!query) {
      return interaction.reply({
        embeds: [buildListEmbed(uid)],
        components: [buildItemSelect(uid)],
      });
    }

    const item = findItem(query);
    if (!item) {
      return interaction.reply({
        content: T(uid, 'buy.notFound', { query }) + formatSuggestions(query) + T(uid, 'buy.notFoundTip'),
        flags: 64,
      });
    }

    if (item.category === 'legendary_craft') {
      return interaction.reply({
        content: T(uid, 'buy.craftOnly', { name: item.name }),
        flags: 64,
      });
    }

    const total = item.price * qty;
    const user = await getUser(uid);

    if (user.balance < total) {
      return interaction.reply({
        content: T(uid, 'buy.needCoins', {
          total: fmtNum(uid, total),
          coin: config.currencyName,
          qty,
          emoji: item.emoji,
          name: item.name,
          bal: fmtNum(uid, user.balance),
        }),
        flags: 64,
      });
    }

    if (item.category === 'special_role' && item.roleId) {
      if (interaction.member?.roles?.cache?.has(item.roleId)) {
        return interaction.reply({
          content: T(uid, 'buy.alreadyHaveRole', { role: item.roleId }),
          flags: 64,
        });
      }
    }

    await updateBalance(uid, -total);
    await addItem(uid, item.id, qty);
    const questProg = await incrementQuest(uid, 'buy');

    let roleNotice = '';
    if (item.category === 'special_role' && item.roleId && interaction.guild) {
      try {
        const member = await interaction.guild.members.fetch(uid);
        if (member) {
          await member.roles.add(item.roleId);
          roleNotice = T(uid, 'buy.roleAdded', { role: item.roleId });
        }
      } catch (rErr) {
        console.error('❌ Failed to assign role on /buy:', rErr);
        roleNotice = T(uid, 'buy.roleFailed');
      }
    }

    const path = require('path');
    const fs = require('fs');
    const { AttachmentBuilder } = require('discord.js');

    const embed = new EmbedBuilder()
      .setTitle(T(uid, 'shop.successTitle'))
      .setColor(0x2ecc71)
      .setDescription(
        T(uid, 'shop.successDesc', {
          qty,
          emoji: item.emoji,
          name: item.name,
          total: fmtNum(uid, total),
          coin: config.currencyName,
          roleNotice,
        }) +
          (questProg
            ? `\n${T(uid, 'work.quest', { label: T(uid, `quest.label.${questProg.type}`), progress: questProg.progress, goal: questProg.goal }).trimEnd()}`
            : '')
      )
      .setFooter({ text: T(uid, 'buy.newBal', { bal: fmtNum(uid, user.balance - total), coin: config.currencyName }) });

    const files = [];
    if (item.assetPath && fs.existsSync(item.assetPath)) {
      const fileName = path.basename(item.assetPath);
      files.push(new AttachmentBuilder(item.assetPath, { name: fileName }));
      embed.setThumbnail(`attachment://${fileName}`);
    }

    await interaction.reply({ embeds: [embed], files });
  },

  async handleComponent(interaction) {
    if (!interaction.customId || interaction.customId !== 'buy_select') return false;

    const uid = interaction.user.id;
    const itemId = interaction.values?.[0];
    const item = shopItems.find((i) => i.id === itemId);
    if (!item) return true;

    try {
      await interaction.deferUpdate();
    } catch (err) {
      console.error('❌ Failed to defer buy component:', err);
      return true;
    }

    const user = await getUser(uid);
    const price = item.price;

    if (user.balance < price) {
      await interaction.editReply({
        content: T(uid, 'buy.needCoins', {
          total: fmtNum(uid, price),
          coin: config.currencyName,
          qty: 1,
          emoji: item.emoji,
          name: item.name,
          bal: fmtNum(uid, user.balance),
        }),
      });
      return true;
    }

    if (item.category === 'special_role' && item.roleId) {
      if (interaction.member?.roles?.cache?.has(item.roleId)) {
        await interaction.editReply({ content: T(uid, 'buy.alreadyHaveRole', { role: item.roleId }) });
        return true;
      }
    }

    await updateBalance(uid, -price);
    await addItem(uid, item.id, 1);
    const questProg = await incrementQuest(uid, 'buy');

    let roleNotice = '';
    if (item.category === 'special_role' && item.roleId && interaction.guild) {
      try {
        const member = await interaction.guild.members.fetch(uid);
        if (member) {
          await member.roles.add(item.roleId);
          roleNotice = T(uid, 'buy.roleAdded', { role: item.roleId });
        }
      } catch (rErr) {
        console.error('❌ Failed to assign role on dropdown buy:', rErr);
        roleNotice = T(uid, 'buy.roleFailed');
      }
    }

    const path = require('path');
    const fs = require('fs');
    const { AttachmentBuilder } = require('discord.js');

    const resultEmbed = new EmbedBuilder()
      .setTitle(T(uid, 'shop.successTitle'))
      .setColor(0x2ecc71)
      .setDescription(
        T(uid, 'shop.successDesc', {
          qty: 1,
          emoji: item.emoji,
          name: item.name,
          total: fmtNum(uid, price),
          coin: config.currencyName,
          roleNotice,
        }) +
          (questProg
            ? `\n${T(uid, 'work.quest', { label: T(uid, `quest.label.${questProg.type}`), progress: questProg.progress, goal: questProg.goal }).trimEnd()}`
            : '')
      );

    const replyPayload = { embeds: [resultEmbed], components: [] };
    if (item.assetPath && fs.existsSync(item.assetPath)) {
      const fileName = path.basename(item.assetPath);
      resultEmbed.setThumbnail(`attachment://${fileName}`);
      replyPayload.files = [new AttachmentBuilder(item.assetPath, { name: fileName })];
    }

    await interaction.editReply(replyPayload);
    return true;
  },

  findItem,
  normalize,
};
