const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { getInventory, removeItem, addItem } = require('../database');
const craftRecipes = require('../craftRecipes');
const { resolveItem, formatSuggestions } = require('../resolveItem');
const { tSync: T } = require('../i18n');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('craft')
    .setDescription('Craft an item from materials (see /recipes)')
    .addStringOption((opt) =>
      opt.setName('item').setDescription('Item to craft (name or ID, e.g. lunar armor)').setRequired(true)
    ),
  aliases: ['rakit', 'buat'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const query = (interaction.options.getString('item') || '').trim();
    if (!query) {
      return interaction.reply({ content: T(uid, 'craft.missingQuery'), flags: 64 });
    }

    const item = resolveItem(query);
    const recipe = item ? craftRecipes.recipes.find((r) => r.item.id === item.id) : null;

    if (!recipe) {
      const craftable = craftRecipes.recipes.map((r) => `**${r.item.name}** (\`${r.item.id}\`)`).join(', ');
      return interaction.reply({
        content: T(uid, 'craft.notCraftable', { query }) + formatSuggestions(query) + T(uid, 'craft.craftableList', { list: craftable }),
        flags: 64,
      });
    }

    const inv = await getInventory(uid);
    const invMap = new Map(inv.map((r) => [r.itemId, r.quantity]));

    let missing = null;
    for (const r of recipe.item.craft) {
      const owned = invMap.get(r.id) || 0;
      if (owned < r.qty) {
        const mat = craftRecipes.shopItems.find((m) => m.id === r.id);
        missing = `${mat ? mat.emoji + ' ' + mat.name : r.id} ${T(uid, 'craft.needHave', { need: r.qty, have: owned })}`;
        break;
      }
    }

    if (missing) {
      return interaction.reply({
        content: T(uid, 'craft.missingMat', { missing }),
        flags: 64,
      });
    }

    for (const r of recipe.item.craft) {
      await removeItem(uid, r.id, r.qty);
    }
    await addItem(uid, recipe.item.id, 1);

    const path = require('path');
    const fs = require('fs');
    const { AttachmentBuilder } = require('discord.js');

    const embed = new EmbedBuilder()
      .setTitle(T(uid, 'craft.title'))
      .setColor(0x95a5a6)
      .setDescription(T(uid, 'craft.desc', { emoji: recipe.item.emoji, name: recipe.item.name, recipe: recipe.recipe }));

    const files = [];
    if (recipe.item.assetPath && fs.existsSync(recipe.item.assetPath)) {
      const fileName = path.basename(recipe.item.assetPath);
      files.push(new AttachmentBuilder(recipe.item.assetPath, { name: fileName }));
      embed.setThumbnail(`attachment://${fileName}`);
    }

    await interaction.reply({ embeds: [embed], files });
  },
};
