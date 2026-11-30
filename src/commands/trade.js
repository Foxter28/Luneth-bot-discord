const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const { getUser, getInventory, updateBalance, addItem, removeItem, incrementQuest } = require('../database');
const shopItems = require('../shopItems');
const { resolveItem, formatSuggestions } = require('../resolveItem');
const config = require('../config');
const { tSync: T, fmtNum } = require('../i18n');

const listings = new Map();
let nextId = 1;
const TRADE_MAX_ACTIVE = 5;

const pendingOffers = new Map();
let nextOfferId = 1;
const OFFER_EXPIRY_MS = 2 * 60 * 1000;
const MIN_OFFER_PRICE = 100;

function offerTotal(offer) {
  return offer.price * offer.qty;
}

function itemById(itemId) {
  return shopItems.find((i) => i.id === itemId);
}

function statLine(item) {
  const e = item.equip;
  if (!e) return '';
  const parts = [];
  if (e.attack) parts.push(`🗡️ ATK +${e.attack}`);
  if (e.defense) parts.push(`🛡️ DEF +${e.defense}`);
  if (e.speed) parts.push(`💨 SPD +${e.speed}`);
  if (e.crit) parts.push(`💥 Crit +${e.crit}%`);
  return parts.join(' · ');
}

function buildListingEmbed(listing, uid = null) {
  const item = itemById(listing.itemId);
  const sellerMention = `<@${listing.sellerId}>`;
  const total = listing.price * listing.qty;
  return new EmbedBuilder()
    .setTitle(T(uid, 'trade.listingTitle'))
    .setColor(0x9b59b6)
    .setDescription(
      `${T(uid, 'trade.seller')} ${sellerMention}\n` +
        `${T(uid, 'trade.item')} ${item.emoji} ${item.name}${item.equip ? `\n${statLine(item)}` : ''}\n` +
        `${T(uid, 'trade.qty')} ${listing.qty}\n` +
        `${T(uid, 'trade.pricePerItem', { price: fmtNum(uid, listing.price), coin: config.currencyName })}\n` +
        `${T(uid, 'trade.total', { total: fmtNum(uid, total), coin: config.currencyName })}`
    )
    .setFooter({ text: T(uid, 'trade.listingFooter', { id: listing.id }) });
}

function buildBuyButton(listingId, uid = null) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`trade_buy_${listingId}`)
      .setLabel(T(uid, 'trade.buyBtn'))
      .setStyle(ButtonStyle.Success)
      .setEmoji('🛒')
  );
}

function buildOfferEmbed(offer, uid = null) {
  const item = itemById(offer.itemId);
  const total = offerTotal(offer);
  return new EmbedBuilder()
    .setTitle(T(uid, 'trade.offerTitle'))
    .setColor(0x9b59b6)
    .setDescription(
      `${T(uid, 'trade.seller')} <@${offer.sellerId}>\n` +
        `${T(uid, 'trade.buyer')} <@${offer.buyerId}>\n` +
        `${item.emoji} **${item.name}** × ${offer.qty} ${item.equip ? `· ${statLine(item)}\n` : '\n'}` +
        `${T(uid, 'trade.pricePerItem', { price: fmtNum(uid, offer.price), coin: config.currencyName })}\n` +
        `${T(uid, 'trade.total', { total: fmtNum(uid, total), coin: config.currencyName })}\n\n` +
        T(uid, 'trade.offerExpires')
    )
    .setFooter({ text: T(uid, 'trade.offerFooter', { id: offer.id }) });
}

function buildOfferButtons(offerId, disabled = false, uid = null) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`trade_accept_${offerId}`)
      .setLabel(T(uid, 'trade.acceptBtn'))
      .setStyle(ButtonStyle.Success)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`trade_decline_${offerId}`)
      .setLabel(T(uid, 'trade.declineBtn'))
      .setStyle(ButtonStyle.Danger)
      .setDisabled(disabled)
  );
}

async function disableOfferMessage(client, offer, content) {
  if (!client || !offer.channelId || !offer.messageId) return;
  try {
    const channel = await client.channels.fetch(offer.channelId);
    const msg = await channel?.messages.fetch(offer.messageId);
    if (msg) {
      await msg.edit({
        embeds: [buildOfferEmbed(offer, offer.buyerId)],
        components: [buildOfferButtons(offer.id, true, offer.buyerId)],
        ...(content ? { content } : {}),
      });
    }
  } catch {}
}

async function handleOfferButton(interaction, offerId, action) {
  const uid = interaction.user.id;
  try {
    await interaction.deferUpdate();
  } catch (err) {
    console.error('❌ Failed to defer trade offer button:', err);
    return true;
  }

  const offer = pendingOffers.get(offerId);
  if (!offer) {
    await interaction.editReply({ content: T(uid, 'trade.offerGone') });
    return true;
  }

  if (uid !== offer.buyerId) {
    await interaction.editReply({ content: T(uid, 'trade.onlyBuyer') });
    return true;
  }

  const item = itemById(offer.itemId);

  if (action === 'decline') {
    clearTimeout(offer.timeoutId);
    pendingOffers.delete(offerId);
    await interaction.editReply({
      content: T(uid, 'trade.declined', { buyer: offer.buyerId, emoji: item.emoji, name: item.name, qty: offer.qty }),
      embeds: [buildOfferEmbed(offer, uid)],
      components: [buildOfferButtons(offer.id, true, uid)],
    });
    return true;
  }

  const total = offerTotal(offer);
  const buyerRow = await getUser(offer.buyerId);
  const sellerInv = await getInventory(offer.sellerId);
  const owned = sellerInv.find((r) => r.itemId === offer.itemId);

  if (buyerRow.balance < total) {
    clearTimeout(offer.timeoutId);
    pendingOffers.delete(offerId);
    await interaction.editReply({
      content: T(uid, 'trade.offerFailedBal', { id: offer.id, buyer: offer.buyerId, coin: config.currencyName, total: fmtNum(uid, total) }),
      embeds: [buildOfferEmbed(offer, uid)],
      components: [buildOfferButtons(offer.id, true, uid)],
    });
    return true;
  }

  if (!owned || owned.quantity < offer.qty) {
    clearTimeout(offer.timeoutId);
    pendingOffers.delete(offerId);
    await interaction.editReply({
      content: T(uid, 'trade.offerFailedStock', { id: offer.id, name: item.name, qty: offer.qty }),
      embeds: [buildOfferEmbed(offer, uid)],
      components: [buildOfferButtons(offer.id, true, uid)],
    });
    return true;
  }

  await removeItem(offer.sellerId, offer.itemId, offer.qty);
  await addItem(offer.buyerId, offer.itemId, offer.qty);
  await updateBalance(offer.buyerId, -total);
  await updateBalance(offer.sellerId, total);
  await incrementQuest(offer.buyerId, 'trade');
  await incrementQuest(offer.sellerId, 'trade');

  clearTimeout(offer.timeoutId);
  pendingOffers.delete(offerId);
  await interaction.editReply({
    content: T(uid, 'trade.accepted', {
      buyer: offer.buyerId,
      emoji: item.emoji,
      name: item.name,
      qty: offer.qty,
      total: fmtNum(uid, total),
      coin: config.currencyName,
    }),
    embeds: [buildOfferEmbed(offer, uid)],
    components: [buildOfferButtons(offer.id, true, uid)],
  });
  return true;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('trade')
    .setDescription('Sell or buy items between players')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Create a listing to sell an item')
        .addStringOption((opt) => opt.setName('item').setDescription('Item ID to sell').setRequired(true))
        .addIntegerOption((opt) => opt.setName('price').setDescription('Price per item').setRequired(true))
        .addIntegerOption((opt) => opt.setName('quantity').setDescription('Quantity to sell').setRequired(false))
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('Show all active trade listings'))
    .addSubcommand((sub) =>
      sub
        .setName('cancel')
        .setDescription('Cancel one of your listings')
        .addIntegerOption((opt) => opt.setName('id').setDescription('Listing ID to cancel').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('offer')
        .setDescription('Offer an item directly to a user (they approve the trade)')
        .addUserOption((opt) => opt.setName('user').setDescription('Buyer / target user to sell to').setRequired(true))
        .addStringOption((opt) => opt.setName('item').setDescription('Item ID to sell').setRequired(true))
        .addIntegerOption((opt) => opt.setName('quantity').setDescription('Quantity to sell (default 1)').setRequired(false))
        .addIntegerOption((opt) => opt.setName('price').setDescription('Price per item, min 100').setRequired(false))
    ),
  aliases: ['tukar', 'pasar'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const sub = interaction.options.getSubcommand(false);

    if (sub === 'create') {
      let itemId = (interaction.options.getString('item') || '').toLowerCase().trim();
      const price = interaction.options.getInteger('price') || 0;
      const qty = interaction.options.getInteger('quantity') || 1;

      if (!itemId) return interaction.reply({ content: T(uid, 'trade.unknownSub'), flags: 64 });
      if (price < 1) return interaction.reply({ content: T(uid, 'trade.minPrice1'), flags: 64 });
      if (qty < 1) return interaction.reply({ content: T(uid, 'trade.minQty1'), flags: 64 });

      const item = resolveItem(itemId);
      if (!item) return interaction.reply({ content: T(uid, 'trade.notFound', { item: itemId }) + formatSuggestions(itemId), flags: 64 });
      itemId = item.id;

      if (item.category === 'legendary_craft') {
        return interaction.reply({ content: T(uid, 'trade.craftOnly', { name: item.name }), flags: 64 });
      }

      const inv = await getInventory(uid);
      const owned = inv.find((r) => r.itemId === itemId);
      if (!owned || owned.quantity < qty) {
        return interaction.reply({ content: T(uid, 'trade.notOwned', { qty, name: item.name }), flags: 64 });
      }

      const myActive = [...listings.values()].filter((l) => l.sellerId === uid).length;
      if (myActive >= TRADE_MAX_ACTIVE) {
        return interaction.reply({ content: T(uid, 'trade.maxListings', { max: TRADE_MAX_ACTIVE }), flags: 64 });
      }

      await removeItem(uid, itemId, qty);

      const listing = {
        id: nextId++,
        sellerId: uid,
        itemId,
        qty,
        price,
        createdAt: Date.now(),
        messageId: null,
        channelId: interaction.channel?.id || null,
      };
      listings.set(listing.id, listing);

      const msg = await interaction.reply({
        embeds: [buildListingEmbed(listing, uid)],
        components: [buildBuyButton(listing.id, uid)],
        fetchReply: true,
      });
      listing.messageId = msg?.id || null;
      if (interaction.channel) listing.channelId = interaction.channel.id;
      return;
    }

    if (sub === 'list') {
      const active = [...listings.values()];
      if (active.length === 0) {
        return interaction.reply({ content: T(uid, 'trade.noneActive'), flags: 64 });
      }

      const lines = active
        .slice(0, 20)
        .map((l) => {
          const item = itemById(l.itemId);
          return `**#${l.id}** · ${item.emoji} ${item.name} ×${l.qty} — **${fmtNum(uid, l.price * l.qty)} ${config.currencyName}** (<@${l.sellerId}>)`;
        })
        .join('\n');

      const embed = new EmbedBuilder()
        .setTitle(T(uid, 'trade.activeTitle'))
        .setColor(0x9b59b6)
        .setDescription(lines)
        .setFooter({ text: T(uid, 'trade.activeFooter') });
      return interaction.reply({ embeds: [embed] });
    }

    if (sub === 'cancel') {
      const id = interaction.options.getInteger('id');
      const listing = listings.get(id);

      if (!listing || listing.sellerId !== uid) {
        return interaction.reply({ content: T(uid, 'trade.cancelNotFound', { id }), flags: 64 });
      }

      await addItem(uid, listing.itemId, listing.qty);
      listings.delete(id);

      try {
        const channel = await interaction.client.channels.fetch(listing.channelId);
        const msg = await channel?.messages.fetch(listing.messageId);
        if (msg) {
          const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(`trade_buy_${id}`)
              .setLabel(T(uid, 'trade.soldCancelledBtn'))
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(true)
              .setEmoji('🚫')
          );
          await msg.edit({ components: [row] });
        }
      } catch {}

      return interaction.reply(T(uid, 'trade.cancelled', { id, qty: listing.qty, name: itemById(listing.itemId).name }));
    }

    if (sub === 'offer') {
      const buyer = interaction.options.getUser('user');
      let itemId = (interaction.options.getString('item') || '').toLowerCase().trim();
      const qty = interaction.options.getInteger('quantity') || 1;
      const price = interaction.options.getInteger('price') || MIN_OFFER_PRICE;

      if (!buyer || buyer.id === uid) {
        return interaction.reply({ content: T(uid, 'trade.offerSelf'), flags: 64 });
      }
      if (qty < 1) return interaction.reply({ content: T(uid, 'trade.minQty1'), flags: 64 });
      if (price < MIN_OFFER_PRICE) {
        return interaction.reply({ content: T(uid, 'trade.minOfferPrice', { min: MIN_OFFER_PRICE, coin: config.currencyName }), flags: 64 });
      }

      const item = resolveItem(itemId);
      if (!item) return interaction.reply({ content: T(uid, 'trade.notFound', { item: itemId }) + formatSuggestions(itemId), flags: 64 });
      itemId = item.id;
      if (item.category === 'legendary_craft') {
        return interaction.reply({ content: T(uid, 'trade.craftOnly', { name: item.name }), flags: 64 });
      }

      const inv = await getInventory(uid);
      const owned = inv.find((r) => r.itemId === itemId);
      if (!owned || owned.quantity < qty) {
        return interaction.reply({ content: T(uid, 'trade.notOwned', { qty, name: item.name }), flags: 64 });
      }

      const offer = {
        id: nextOfferId++,
        sellerId: uid,
        buyerId: buyer.id,
        itemId,
        qty,
        price,
        createdAt: Date.now(),
        messageId: null,
        channelId: interaction.channel?.id || null,
        timeoutId: null,
      };
      pendingOffers.set(offer.id, offer);

      let posted;
      try {
        posted = await interaction.reply({
          content: `<@${buyer.id}>`,
          embeds: [buildOfferEmbed(offer, uid)],
          components: [buildOfferButtons(offer.id, false, uid)],
          fetchReply: true,
        });
      } catch (err) {
        pendingOffers.delete(offer.id);
        throw err;
      }
      offer.messageId = posted?.id;
      if (posted?.channel?.id) offer.channelId = posted.channel.id;

      offer.timeoutId = setTimeout(async () => {
        const current = pendingOffers.get(offer.id);
        if (!current) return;
        clearTimeout(current.timeoutId);
        pendingOffers.delete(offer.id);
        await disableOfferMessage(interaction.client, current, T(buyer.id, 'trade.offerExpiredMsg', { id: offer.id, buyer: buyer.id }));
      }, OFFER_EXPIRY_MS);

      return;
    }

    return interaction.reply({ content: T(uid, 'trade.unknownSub'), flags: 64 });
  },

  async handleComponent(interaction) {
    const customId = interaction.customId || '';
    const uid = interaction.user.id;

    if (customId.startsWith('trade_accept_') || customId.startsWith('trade_decline_')) {
      const offerId = parseInt(customId.replace(/^trade_(accept|decline)_/, ''), 10);
      const action = customId.startsWith('trade_accept_') ? 'accept' : 'decline';
      return handleOfferButton(interaction, offerId, action);
    }

    if (!customId.startsWith('trade_buy_')) return false;
    const listingId = parseInt(customId.replace('trade_buy_', ''), 10);
    const listing = listings.get(listingId);

    try {
      await interaction.deferUpdate();
    } catch (err) {
      console.error('❌ Failed to defer trade buy:', err);
      return true;
    }

    if (!listing) {
      await interaction.editReply({ content: T(uid, 'trade.unavailable'), flags: 64 });
      return true;
    }

    if (listing.sellerId === uid) {
      await interaction.editReply({ content: T(uid, 'trade.ownListing'), flags: 64 });
      return true;
    }

    const buyer = await getUser(uid);
    const total = listing.price * listing.qty;

    if (buyer.balance < total) {
      await interaction.editReply({
        content: T(uid, 'trade.needCoinsBuy', { total: fmtNum(uid, total), coin: config.currencyName, bal: fmtNum(uid, buyer.balance) }),
        flags: 64,
      });
      return true;
    }

    await updateBalance(uid, -total);
    await updateBalance(listing.sellerId, total);
    await addItem(uid, listing.itemId, listing.qty);
    await incrementQuest(uid, 'trade');
    await incrementQuest(listing.sellerId, 'trade');

    const item = itemById(listing.itemId);

    listings.delete(listingId);
    try {
      const channel = await interaction.client.channels.fetch(listing.channelId);
      const msg = await channel?.messages.fetch(listing.messageId);
      if (msg) {
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`trade_buy_${listingId}`)
            .setLabel(T(uid, 'trade.soldBtn'))
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true)
            .setEmoji('✅')
        );
        await msg.edit({ components: [row], embeds: [buildListingEmbed(listing, uid)] });
      }
    } catch {}

    try {
      const seller = await interaction.client.users.fetch(listing.sellerId);
      await seller.send(T(listing.sellerId, 'trade.soldDM', { emoji: item.emoji, name: item.name, qty: listing.qty, total: fmtNum(listing.sellerId, total), coin: config.currencyName }));
    } catch {}

    await interaction.editReply({
      content: T(uid, 'trade.bought', { qty: listing.qty, emoji: item.emoji, name: item.name, total: fmtNum(uid, total), coin: config.currencyName }),
      flags: 64,
    });
    return true;
  },

  listings,
  buildListingEmbed,
  buildBuyButton,
  pendingOffers,
  buildOfferEmbed,
  buildOfferButtons,
};
