const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const shopItems = require('../shopItems');
const { craftable } = require('../craftRecipes');
const { DUNGEONS } = require('./work');
const { ORE_TARGETS, GEN_DROPS } = require('./mine');
const { DROP_TABLE } = require('./battle');
const config = require('../config');
const { resolveItem, formatSuggestions } = require('../resolveItem');
const { tSync: T, fmtNum } = require('../i18n');

const CRATE_CONTENTS = {
  crate_common: { categories: ['material', 'common_weapon'], label: 'Common Crate' },
  crate_rare: { categories: ['rare_weapon', 'relic', 'offhand'], label: 'Rare Crate' },
  crate_legendary: { categories: ['legendary_weapon'], label: 'Legendary Crate' },
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('iteminfo')
    .setDescription('Look up item details and how to obtain it')
    .addStringOption((opt) =>
      opt.setName('item')
        .setDescription('Item name or ID (e.g. moonfern, iron sword)')
        .setRequired(true)
    ),
  aliases: ['item', 'infoitem'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const query = (interaction.options.getString('item') || '').toLowerCase().trim();
    if (!query) {
      return interaction.reply({ content: T(uid, 'iteminfo.missingQuery'), flags: 64 });
    }

    const item = resolveItem(query);
    if (!item) {
      return interaction.reply({
        content: T(uid, 'iteminfo.notFound', { query }) + formatSuggestions(query) + T(uid, 'iteminfo.notFoundTip'),
        flags: 64,
      });
    }

    const sources = [];

    if ((item.price && item.category !== 'legendary_craft' && item.category !== 'crate') || item.category === 'crate') {
      sources.push(T(uid, 'iteminfo.srcShop', { price: fmtNum(uid, item.price), coin: config.currencyName }));
    }

    const recipe = craftable.find((r) => r.id === item.id);
    if (recipe) {
      const parts = recipe.craft.map((c) => {
        const mat = shopItems.find((m) => m.id === c.id);
        return `${c.qty}x ${mat ? mat.emoji + ' ' + mat.name : c.id}`;
      });
      sources.push(T(uid, 'iteminfo.srcCraft', { parts: parts.join(', ') }));
    }

    const workDungeons = DUNGEONS.filter((d) => d.drops.includes(item.id));
    if (workDungeons.length > 0) {
      const dungeonNames = workDungeons.map((d) => T(uid, `work.dungeon.${d.id}.name`)).join(', ');
      sources.push(T(uid, 'iteminfo.srcWork', { dungeons: dungeonNames }));
    }

    let isMineDrop = GEN_DROPS.includes(item.id) || Object.values(ORE_TARGETS).some((o) => o.id === item.id);
    if (isMineDrop) {
      sources.push(T(uid, 'iteminfo.srcMine'));
    }

    if (DROP_TABLE.find((d) => d.itemId === item.id)) {
      sources.push(T(uid, 'iteminfo.srcBattle'));
    }

    const matchingCrates = [];
    if (item.category) {
      for (const cData of Object.values(CRATE_CONTENTS)) {
        if (cData.categories.includes(item.category)) matchingCrates.push(cData.label);
      }
      if (matchingCrates.length > 0) {
        sources.push(T(uid, 'iteminfo.srcCrate', { crates: matchingCrates.join(', ') }));
      }
    }

    const sellPrice = Math.floor((item.price || 0) * 0.5);

    let statsStr = '';
    if (item.equip) {
      const e = item.equip;
      const parts = [];
      if (e.attack) parts.push(`🗡️ +${e.attack} ATK`);
      if (e.defense) parts.push(`🛡️ +${e.defense} DEF`);
      if (e.speed) parts.push(`💨 +${e.speed} SPD`);
      if (e.crit) parts.push(`💥 +${e.crit}% CRIT`);
      statsStr = parts.join(' · ');
    }

    const path = require('path');
    const fs = require('fs');
    const { AttachmentBuilder } = require('discord.js');

    const embed = new EmbedBuilder()
      .setColor(0x3498db)
      .setTitle(`${item.emoji || '📦'} ${item.name}`)
      .setDescription(
        `**ID:** \`${item.id}\`\n` +
        `${T(uid, 'iteminfo.category')} ${item.category.toUpperCase().replace('_', ' ')}\n` +
        `${T(uid, 'iteminfo.sellPrice')} ${sellPrice > 0 ? `${fmtNum(uid, sellPrice)} ${config.currencyName}` : T(uid, 'iteminfo.cannotSell')}\n\n` +
        `${T(uid, 'iteminfo.descLabel')}\n_${item.description}_\n\n` +
        (statsStr ? `${T(uid, 'iteminfo.statsLabel')}\n${statsStr}\n\n` : '') +
        `${T(uid, 'iteminfo.howToGet')}\n${sources.length > 0 ? sources.join('\n') : T(uid, 'iteminfo.unknown')}`
      );

    const files = [];
    if (item.assetPath && fs.existsSync(item.assetPath)) {
      const fileName = path.basename(item.assetPath);
      files.push(new AttachmentBuilder(item.assetPath, { name: fileName }));
      embed.setThumbnail(`attachment://${fileName}`);
    }

    await interaction.reply({ embeds: [embed], files });
  },
};
