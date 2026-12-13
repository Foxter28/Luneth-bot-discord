const { SlashCommandBuilder } = require('discord.js');
const { userExists, getActivePrefixes } = require('../database');
const { buildWelcomeEmbed, buildWelcomeSelect } = require('../onboarding');
const { buildLanguageRow, buildLanguageEmbed } = require('./language');
const config = require('../config');
const { ensureUserLang, t } = require('../i18n');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('start')
    .setDescription('🌙 Get started with Luneth — beginners guide & starter balance'),

  // For prefix: "lustart" → works automatically since name is "start".

  async execute(interaction) {
    await interaction.deferReply().catch(() => {});
    const uid = interaction.user.id;
    const isNew = !(await userExists(uid));

    // First /start: pick a language first. The picker button grants the role.
    if (isNew) {
      return interaction.editReply({
        embeds: [buildLanguageEmbed()],
        components: [buildLanguageRow(uid)],
      });
    }

    // Returning player: no language picker, just the guide.
    const [activePrefix] = await getActivePrefixes(interaction.guild?.id, config.prefix, config.prefixAliases);
    await ensureUserLang(uid);

    await interaction.editReply({
      content: await t(uid, 'welcome.alreadyRegistered'),
      embeds: [buildWelcomeEmbed(activePrefix, uid)],
      components: [buildWelcomeSelect(uid)],
    });
  },
};
