const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const { getUser, getInventory, updateBalance, removeItem, setEquip, incrementQuest } = require('../database');
const shopItems = require('../shopItems');
const { resolveItem, formatSuggestions } = require('../resolveItem');
const config = require('../config');
const { tSync: T, fmtNum } = require('../i18n');

function sellPrice(item) {
  return Math.max(1, Math.round(item.price * 0.5));
}

const pendingSells = new Map();

function buildConfirmEmbed(sellItems, total, uid = null) {
  const lines = sellItems
    .slice(0, 15)
    .map((s) => `${s.emoji} **${s.name}** ×${s.qty} — **${fmtNum(uid, s.value)} ${config.currencyName}**`)
    .join('\n');
  const extra = sellItems.length > 15 ? T(uid, 'sell.andMore', { n: sellItems.length - 15 }) : '';
  return new EmbedBuilder()
    .setTitle(T(uid, 'sell.confirmTitle'))
    .setColor(0xf1c40f)
    .setDescription(
      T(uid, 'sell.confirmDesc', {
        count: sellItems.reduce((a, s) => a + s.qty, 0),
        types: sellItems.length,
        lines,
        extra,
        total: fmtNum(uid, total),
        coin: config.currencyName,
      })
    )
    .setFooter({ text: T(uid, 'sell.confirmFooter') });
}

function buildConfirmRow(uid = null) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('sell_confirm').setLabel(T(uid, 'sell.confirmBtn')).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('sell_cancel').setLabel(T(uid, 'sell.cancelBtn')).setStyle(ButtonStyle.Danger)
  );
}

async function unequipIfSold(userId, itemId) {
  const user = await getUser(userId);
  for (const slot of ['weapon', 'armor', 'offhand']) {
    if (user[slot] === itemId) await setEquip(userId, slot, null);
  }
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('sell')
    .setDescription('Sell items from your inventory to the shop')
    .addStringOption((opt) => opt.setName('item').setDescription('Item name or ID to sell (see /inventory)').setRequired(false))
    .addIntegerOption((opt) => opt.setName('quantity').setDescription('Quantity to sell (default 1)').setRequired(false))
    .addStringOption((opt) =>
      opt.setName('category').setDescription('Sell ALL items in a category, or "all" for everything').setRequired(false)
    ),
  aliases: ['jual'],

  async execute(interaction) {
    const uid = interaction.user.id;
    let itemId = (interaction.options.getString('item') || '').trim().toLowerCase();
    const qty = Math.max(1, interaction.options.getInteger('quantity') || 1);
    let category = (interaction.options.getString('category') || '').trim().toLowerCase();

    const validCats = [...new Set(shopItems.map((i) => i.category))];
    if (!category && (itemId === 'all' || itemId === 'semua' || validCats.includes(itemId))) {
      category = itemId === 'semua' ? 'all' : itemId;
      itemId = '';
    }

    const inv = await getInventory(uid);
    if (inv.length === 0) {
      return interaction.reply({ content: T(uid, 'sell.emptyInv'), flags: 64 });
    }

    if (!itemId && category) {
      let sellItems;
      if (category === 'all') {
        sellItems = inv.map((r) => {
          const item = shopItems.find((i) => i.id === r.itemId);
          return item ? { itemId: r.itemId, qty: r.quantity, name: item.name, emoji: item.emoji, value: sellPrice(item) * r.quantity } : null;
        }).filter(Boolean);
      } else {
        if (!validCats.includes(category)) {
          return interaction.reply({
            content: T(uid, 'sell.badCat', { cat: category, list: validCats.join(', ') }),
            flags: 64,
          });
        }
        sellItems = inv
          .map((r) => {
            const item = shopItems.find((i) => i.id === r.itemId && i.category === category);
            return item ? { itemId: r.itemId, qty: r.quantity, name: item.name, emoji: item.emoji, value: sellPrice(item) * r.quantity } : null;
          })
          .filter(Boolean);
      }

      if (sellItems.length === 0) {
        return interaction.reply({ content: T(uid, 'sell.noneInCat'), flags: 64 });
      }

      const total = sellItems.reduce((a, s) => a + s.value, 0);
      pendingSells.set(uid, { sellItems, total });

      await interaction.reply({
        embeds: [buildConfirmEmbed(sellItems, total, uid)],
        components: [buildConfirmRow(uid)],
        flags: 64,
      });
      return;
    }

    if (!itemId) {
      return interaction.reply({ content: T(uid, 'sell.missingItem'), flags: 64 });
    }

    const item = resolveItem(itemId);
    if (!item) {
      return interaction.reply({
        content: T(uid, 'sell.notFound', { item: itemId }) + formatSuggestions(itemId) + T(uid, 'sell.notFoundTip'),
        flags: 64,
      });
    }
    itemId = item.id;

    const owned = inv.find((r) => r.itemId === itemId);
    if (!owned || owned.quantity < qty) {
      const have = owned ? owned.quantity : 0;
      return interaction.reply({
        content: T(uid, 'sell.notEnough', { have, name: item.name, qty }),
        flags: 64,
      });
    }

    const price = sellPrice(item) * qty;
    await removeItem(uid, itemId, qty);
    await updateBalance(uid, price);
    await unequipIfSold(uid, itemId);
    const questProg = await incrementQuest(uid, 'sell');

    await interaction.reply(
      T(uid, 'sell.soldSingle', {
        qty,
        emoji: item.emoji,
        name: item.name,
        price: fmtNum(uid, price),
        coin: config.currencyName,
        each: fmtNum(uid, sellPrice(item)),
      }) +
        (questProg
          ? `\n${T(uid, 'work.quest', { label: T(uid, `quest.label.${questProg.type}`), progress: questProg.progress, goal: questProg.goal }).trimEnd()}`
          : '')
    );
  },

  async handleComponent(interaction) {
    if (!interaction.customId || (interaction.customId !== 'sell_confirm' && interaction.customId !== 'sell_cancel')) {
      return false;
    }

    const uid = interaction.user.id;
    const pending = pendingSells.get(uid);

    try {
      await interaction.deferUpdate();
    } catch (err) {
      console.error('❌ Failed to defer sell component:', err);
      return true;
    }

    if (!pending) {
      await interaction.editReply({ content: T(uid, 'sell.expired'), flags: 64 });
      return true;
    }

    if (interaction.customId === 'sell_cancel') {
      pendingSells.delete(uid);
      await interaction.editReply({ content: T(uid, 'sell.cancelled'), flags: 64 });
      return true;
    }

    for (const s of pending.sellItems) {
      const owned = (await getInventory(uid)).find((r) => r.itemId === s.itemId);
      if (owned && owned.quantity >= s.qty) {
        await removeItem(uid, s.itemId, s.qty);
        await unequipIfSold(uid, s.itemId);
      }
    }
    await updateBalance(uid, pending.total);
    pendingSells.delete(uid);
    const questProgSell = await incrementQuest(uid, 'sell');

    await interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setTitle(T(uid, 'sell.bulkTitle'))
          .setColor(0x2ecc71)
          .setDescription(
            T(uid, 'sell.bulkDesc', {
              count: pending.sellItems.reduce((a, s) => a + s.qty, 0),
              total: fmtNum(uid, pending.total),
              coin: config.currencyName,
            }) +
              (questProgSell
                ? `\n${T(uid, 'work.quest', { label: T(uid, `quest.label.${questProgSell.type}`), progress: questProgSell.progress, goal: questProgSell.goal }).trimEnd()}`
                : '')
          ),
      ],
      components: [],
    });
    return true;
  },

  sellPrice,
  pendingSells,
  buildConfirmEmbed,
  buildConfirmRow,
};
