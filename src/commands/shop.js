const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const shopItems = require('../shopItems');
const { getUser, updateBalance, addItem } = require('../database');
const config = require('../config');
const { tSync: T, fmtNum } = require('../i18n');

const CATEGORY_ORDER = ['common_weapon', 'rare_weapon', 'legendary_weapon', 'material', 'armor', 'offhand', 'relic', 'special_role', 'crate'];
const CATEGORY_META = {
  common_weapon: { emoji: '⚔️', role: '⚔️ Equip' },
  rare_weapon: { emoji: '🗡️', role: '⚔️ Equip' },
  legendary_weapon: { emoji: '🌟', role: '⚔️ Equip' },
  material: { emoji: '🧱', role: '🧪 Material' },
  armor: { emoji: '🛡️', role: '🛡️ Equip' },
  offhand: { emoji: '🛡️', role: '🛡️ Equip' },
  relic: { emoji: '💠', role: '💠 Material' },
  special_role: { emoji: '👑', role: '🏷️ Server Role' },
  crate: { emoji: '📦', role: '📦 Crate' },
};

const MAX_QTY = 99;
const carts = new Map();

function catLabel(cat, uid = null) {
  return T(uid, `shop.cat.${cat}`);
}
function catDesc(cat, uid = null) {
  return T(uid, `shop.desc.${cat}`);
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

const CORE_CATEGORIES = ['common_weapon', 'rare_weapon', 'legendary_weapon', 'material', 'crate'];

function buildItemsEmbed(activeCat = null, uid = null) {
  if (activeCat) {
    const meta = CATEGORY_META[activeCat];
    const list = shopItems.filter((i) => i.category === activeCat);
    const desc = list
      .map((i) => {
        const stats = statLine(i);
        const buyable = i.category !== 'legendary_craft';
        return (
          `${i.emoji} **${i.name}** — ${fmtNum(uid, i.price)} ${config.currencyName}${buyable ? '' : ' (🔒 craft-only)'}\n` +
          `${i.description}${stats ? `\n-# ${stats}` : ''} (\`${i.id}\`)`
        );
      })
      .join('\n\n');
    return new EmbedBuilder()
      .setThumbnail('https://cdn.discordapp.com/emojis/1547167662658953306.png')
      .setTitle(`${meta.emoji} ${catLabel(activeCat, uid)}`)
      .setColor(0x9b59b6)
      .setDescription(`> ${catDesc(activeCat, uid)}\n\n${desc}`)
      .setFooter({ text: T(uid, 'shop.pickItemFooter') });
  }

  const lines = CORE_CATEGORIES.map((cat) => {
    const items = shopItems.filter((i) => i.category === cat);
    const meta = CATEGORY_META[cat];
    const priceRange = items.length
      ? `${fmtNum(uid, Math.min(...items.map((i) => i.price)))}–${fmtNum(uid, Math.max(...items.map((i) => i.price)))} ${config.currencyName}`
      : '—';
    const sample = items.slice(0, 2).map((i) => i.emoji).join(' ');
    return `${meta.emoji} **${catLabel(cat, uid)}** — ${sample}\n-# ${catDesc(cat, uid)} · ${priceRange} · ${meta.role}`;
  }).join('\n\n');

  return new EmbedBuilder()
    .setThumbnail('https://cdn.discordapp.com/emojis/1547167662658953306.png')
    .setTitle(T(uid, 'shop.marketTitle'))
    .setColor(0x9b59b6)
    .setDescription(`${T(uid, 'shop.marketDesc')}\n\n${lines}\n\n${T(uid, 'shop.roleLegend')}`)
    .setFooter({ text: T(uid, 'shop.pickCatFooter') });
}

function buildCategorySelect(uid = null) {
  const options = CATEGORY_ORDER.map((cat) => {
    const meta = CATEGORY_META[cat];
    const count = shopItems.filter((i) => i.category === cat).length;
    return {
      label: `${catLabel(cat, uid)} (${count})`,
      value: cat,
      emoji: meta.emoji,
      description: catDesc(cat, uid).slice(0, 100),
    };
  });
  const menu = new StringSelectMenuBuilder()
    .setCustomId('shop_cat_select')
    .setPlaceholder(T(uid, 'shop.chooseCat'))
    .addOptions(options);
  return new ActionRowBuilder().addComponents(menu);
}

function buildItemSelect(category, uid = null) {
  const items = shopItems.filter((i) => i.category === category && i.category !== 'legendary_craft');
  const options = items.map((i) => ({
    label: `${i.name} — ${fmtNum(uid, i.price)} ${config.currencyName}`.slice(0, 100),
    value: i.id,
    emoji: i.emoji || undefined,
    description: `${statLine(i) || i.description}`.slice(0, 100),
  }));
  const menu = new StringSelectMenuBuilder()
    .setCustomId('shop_buy_select')
    .setPlaceholder(T(uid, 'shop.selectItem'))
    .addOptions(options);
  return new ActionRowBuilder().addComponents(menu);
}

function buildBackButton(uid = null) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('shop_back').setLabel(T(uid, 'shop.back')).setStyle(ButtonStyle.Secondary)
  );
}

function buildControlRow(qty = 1, uid = null) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('shop_qty_dec').setLabel('➖').setStyle(ButtonStyle.Secondary).setDisabled(qty <= 1),
    new ButtonBuilder().setCustomId('shop_qty_label').setLabel(T(uid, 'shop.qtyLabel', { qty })).setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId('shop_qty_inc').setLabel('➕').setStyle(ButtonStyle.Secondary).setDisabled(qty >= MAX_QTY),
    new ButtonBuilder().setCustomId('shop_confirm_buy').setLabel(T(uid, 'shop.buyBtn')).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('shop_cancel').setLabel(T(uid, 'shop.cancelBtn')).setStyle(ButtonStyle.Danger)
  );
}

function buildBoughtEmbed(item, qty, balance, uid = null) {
  const total = item.price * qty;
  const stats = statLine(item);
  const meta = CATEGORY_META[item.category];
  const lines = [
    `${meta ? meta.emoji + ' ' + catLabel(item.category, uid) : item.category}`,
    `${item.description}`,
    stats ? `-# ${stats}` : '',
    '',
    T(uid, 'shop.priceEach', { price: fmtNum(uid, item.price), coin: config.currencyName }),
    T(uid, 'shop.quantity', { qty }),
    T(uid, 'shop.total', { total: fmtNum(uid, total), coin: config.currencyName }),
    T(uid, 'shop.yourBal', { bal: fmtNum(uid, balance), coin: config.currencyName }),
  ];
  if (balance < total) lines.push('', T(uid, 'shop.insufficient'));
  return new EmbedBuilder()
    .setThumbnail('https://cdn.discordapp.com/emojis/1547167662658953306.png')
    .setTitle(`${item.emoji} ${item.name}`)
    .setColor(0x9b59b6)
    .setDescription(lines.join('\n'));
}

async function handleComponent(interaction) {
  const customId = interaction.customId;
  if (!customId || !customId.startsWith('shop_')) return false;

  const userId = interaction.user.id;
  try {
    await interaction.deferUpdate();
  } catch (err) {
    console.error('❌ Failed to defer shop component:', err);
    return true;
  }

  try {
    let cart = carts.get(userId);

    if (customId === 'shop_cat_select') {
      const cat = interaction.values?.[0];
      if (!cat) return true;
      await interaction.editReply({
        embeds: [buildItemsEmbed(cat, userId)],
        components: [buildCategorySelect(userId), buildItemSelect(cat, userId), buildBackButton(userId)],
      });
      return true;
    }

    if (customId === 'shop_back') {
      carts.delete(userId);
      await interaction.editReply({
        embeds: [buildItemsEmbed(null, userId)],
        components: [buildCategorySelect(userId)],
      });
      return true;
    }

    if (customId === 'shop_buy_select') {
      const itemId = interaction.values?.[0];
      const item = shopItems.find((i) => i.id === itemId);
      if (!item) return true;
      cart = { itemId, qty: 1 };
      carts.set(userId, cart);
      const user = await getUser(userId);
      await interaction.editReply({
        embeds: [buildBoughtEmbed(item, cart.qty, user.balance, userId)],
        components: [buildCategorySelect(userId), buildItemSelect(item.category, userId), buildControlRow(cart.qty, userId)],
      });
      return true;
    }

    if (!cart) {
      await interaction.editReply({ embeds: [buildItemsEmbed(null, userId)], components: [buildCategorySelect(userId)] });
      return true;
    }
    const item = shopItems.find((i) => i.id === cart.itemId);
    if (!item) {
      carts.delete(userId);
      await interaction.editReply({ embeds: [buildItemsEmbed(null, userId)], components: [buildCategorySelect(userId)] });
      return true;
    }

    if (customId === 'shop_qty_inc') {
      cart.qty = Math.min(cart.qty + 1, MAX_QTY);
      carts.set(userId, cart);
      const user = await getUser(userId);
      await interaction.editReply({
        embeds: [buildBoughtEmbed(item, cart.qty, user.balance, userId)],
        components: [buildCategorySelect(userId), buildItemSelect(item.category, userId), buildControlRow(cart.qty, userId)],
      });
      return true;
    }

    if (customId === 'shop_qty_dec') {
      cart.qty = Math.max(cart.qty - 1, 1);
      carts.set(userId, cart);
      const user = await getUser(userId);
      await interaction.editReply({
        embeds: [buildBoughtEmbed(item, cart.qty, user.balance, userId)],
        components: [buildCategorySelect(userId), buildItemSelect(item.category, userId), buildControlRow(cart.qty, userId)],
      });
      return true;
    }

    if (customId === 'shop_cancel') {
      carts.delete(userId);
      const embed = buildItemsEmbed(null, userId).setFooter({ text: T(userId, 'shop.cancelledFooter') });
      await interaction.editReply({ embeds: [embed], components: [buildCategorySelect(userId)] });
      return true;
    }

    if (customId === 'shop_confirm_buy') {
      const user = await getUser(userId);
      const total = item.price * cart.qty;
      if (user.balance < total) {
        await interaction.editReply({
          embeds: [buildBoughtEmbed(item, cart.qty, user.balance, userId)],
          components: [buildCategorySelect(userId), buildItemSelect(item.category, userId), buildControlRow(cart.qty, userId)],
        });
        return true;
      }

      if (item.category === 'special_role' && item.roleId) {
        if (interaction.member?.roles?.cache?.has(item.roleId)) {
          await interaction.editReply({ content: T(userId, 'buy.alreadyHaveRole', { role: item.roleId }) });
          return true;
        }
      }

      await updateBalance(userId, -total);
      await addItem(userId, item.id, cart.qty);

      let roleNotice = '';
      if (item.category === 'special_role' && item.roleId && interaction.guild) {
        try {
          const member = await interaction.guild.members.fetch(userId);
          if (member) {
            await member.roles.add(item.roleId);
            roleNotice = T(userId, 'buy.roleAdded', { role: item.roleId });
          }
        } catch (rErr) {
          console.error('❌ Failed to assign role on purchase:', rErr);
          roleNotice = T(userId, 'buy.roleFailed');
        }
      }

      const purchasedQty = cart.qty;
      carts.delete(userId);

      const doneEmbed = new EmbedBuilder()
        .setTitle(T(userId, 'shop.successTitle'))
        .setColor(0x2ecc71)
        .setDescription(
          T(userId, 'shop.successDesc', {
            qty: purchasedQty,
            emoji: item.emoji,
            name: item.name,
            total: fmtNum(userId, total),
            coin: config.currencyName,
            roleNotice,
          })
        );
      await interaction.editReply({
        embeds: [doneEmbed],
        components: [buildCategorySelect(userId), buildItemSelect(item.category, userId)],
      });
      return true;
    }
  } catch (err) {
    console.error('❌ Error in shop component handler:', err);
    try {
      await interaction.editReply({ content: T(userId, 'shop.err') });
    } catch { /* ignore */ }
  }

  return true;
}

module.exports = {
  data: new SlashCommandBuilder().setName('shop').setDescription('View items available to buy'),
  aliases: ['toko', 'market', 'store'],

  async execute(interaction) {
    const uid = interaction.user.id;
    await interaction.reply({
      embeds: [buildItemsEmbed(null, uid)],
      components: [buildCategorySelect(uid)],
    });
  },

  handleComponent,
  carts,
};
