const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { removeItem, addItem, getInventory } = require('../database');
const shopItems = require('../shopItems');
const config = require('../config');
const { resolveItem } = require('../resolveItem');
const { tSync: T, fmtNum } = require('../i18n');

const CRATE_CONTENTS = {
  crate_common: { categories: ['material', 'common_weapon'], emoji: '<:commonchest:1546531615180595270>', label: 'Common' },
  crate_rare: { categories: ['rare_weapon', 'relic', 'offhand'], emoji: '<:rarechest:1546531721133162536>', label: 'Rare' },
  crate_legendary: { categories: ['legendary_weapon'], emoji: '<:legendarychest:1546531659917033562>', label: 'Legendary' },
};

function resolveCrateId(query) {
  if (!query) return null;
  const raw = String(query).toLowerCase().trim();
  if (CRATE_CONTENTS[raw]) return raw;

  const item = resolveItem(raw);
  if (item && CRATE_CONTENTS[item.id]) return item.id;

  if (raw.includes('leg')) return 'crate_legendary';
  if (raw.includes('rar')) return 'crate_rare';
  if (raw.includes('com')) return 'crate_common';

  return null;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('open')
    .setDescription('Open a crate from your inventory')
    .addStringOption((opt) => opt.setName('crate').setDescription('Crate ID (from /shop)').setRequired(true)),
  aliases: ['buka', 'peti'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const rawInput = interaction.options.getString('crate');
    const crateId = resolveCrateId(rawInput);
    const crate = crateId ? CRATE_CONTENTS[crateId] : null;

    if (!crate) {
      return interaction.reply({ content: T(uid, 'open.invalid'), flags: 64 });
    }

    const inv = await getInventory(uid);
    const crateRow = inv.find((r) => r.itemId === crateId);

    if (!crateRow || crateRow.quantity < 1) {
      return interaction.reply({
        content: T(uid, 'open.notOwned', { label: crate.label }),
        flags: 64,
      });
    }

    const pool = shopItems.filter((i) => crate.categories.includes(i.category));
    if (pool.length === 0) {
      return interaction.reply({ content: T(uid, 'open.emptyPool'), flags: 64 });
    }
    const reward = pool[Math.floor(Math.random() * pool.length)];

    await removeItem(uid, crateId, 1);
    await addItem(uid, reward.id, 1);

    const path = require('path');
    const fs = require('fs');
    const { AttachmentBuilder } = require('discord.js');

    const embed = new EmbedBuilder()
      .setColor(0xf1c40f)
      .setTitle(T(uid, 'open.title', { emoji: crate.emoji, label: crate.label }))
      .setDescription(
        T(uid, 'open.desc', {
          label: crate.label,
          emoji: reward.emoji,
          name: reward.name,
          price: fmtNum(uid, reward.price),
          coin: config.currencyName,
        })
      )
      .setFooter({ text: T(uid, 'open.footer', { prefix: config.prefixAliases[0] || 'lu', id: crateId }) });

    const files = [];
    if (reward.assetPath && fs.existsSync(reward.assetPath)) {
      const fileName = path.basename(reward.assetPath);
      files.push(new AttachmentBuilder(reward.assetPath, { name: fileName }));
      embed.setThumbnail(`attachment://${fileName}`);
    }

    await interaction.reply({ embeds: [embed], files });
  },
};
