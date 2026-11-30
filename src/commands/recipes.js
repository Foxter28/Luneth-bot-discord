const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const craftRecipes = require('../craftRecipes');
const shopItems = require('../shopItems');
const config = require('../config');
const { tSync: T, fmtNum } = require('../i18n');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('recipes')
    .setDescription('List all available crafting recipes'),
  aliases: ['resep', 'recipe'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const blocks = craftRecipes.recipes.map((r, i) => {
      const item = r.item;
      const matLines = item.craft.map((c) => {
        const mat = shopItems.find((m) => m.id === c.id);
        const emoji = mat?.emoji || '📦';
        const name = mat?.name || c.id;
        return `> • ${emoji} **${name}** \`x${c.qty}\``;
      }).join('\n');

      return (
        `### **${i + 1}.** ${item.emoji} **${item.name}**\n` +
        matLines +
        T(uid, 'recipes.lineFooter', { id: item.id, price: fmtNum(uid, item.price), coin: config.currencyName })
      );
    });

    const embed = new EmbedBuilder()
      .setTitle(T(uid, 'recipes.title'))
      .setColor(0x5865f2)
      .setDescription(
        T(uid, 'recipes.header', {
          blocks: blocks.join('\n\n'),
          prefix: config.prefixAliases[0] || 'lu',
        })
      )
      .setFooter({ text: T(uid, 'recipes.footer', { count: craftRecipes.recipes.length }) });

    await interaction.reply({ embeds: [embed] });
  },
};
