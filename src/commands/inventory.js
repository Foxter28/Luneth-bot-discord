const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { getInventory } = require('../database');
const shopItems = require('../shopItems');
const { tSync: T } = require('../i18n');

module.exports = {
  data: new SlashCommandBuilder().setName('inventory').setDescription('View your inventory'),
  aliases: ['inv', 'tas', 'bag'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const inv = await getInventory(uid);
    if (inv.length === 0) {
      return interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle(T(uid, 'inv.title', { user: interaction.user.username }))
            .setDescription(T(uid, 'inv.empty')),
        ],
      });
    }

    const totalItems = inv.reduce((sum, r) => sum + r.quantity, 0);

    const itemsList = inv
      .map((row) => {
        const item = shopItems.find((i) => i.id === row.itemId);
        const name = item?.name || row.itemId;
        const emoji = item?.emoji || '📦';
        return `> ${emoji} **${name}** \`x${row.quantity}\``;
      })
      .join('\n');

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle(T(uid, 'inv.title', { user: interaction.user.username }))
      .setDescription(T(uid, 'inv.stored') + itemsList + '\n\n' + T(uid, 'inv.tip'))
      .setFooter({ text: T(uid, 'inv.footer', { types: inv.length, total: totalItems }) });

    await interaction.reply({ embeds: [embed] });
  },
};
