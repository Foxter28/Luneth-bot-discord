const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { t, setUserLang, normalizeLang, LANG_LABELS } = require('../i18n');
const { getOrCreateUser, getActivePrefixes } = require('../database');
const { buildWelcomeEmbed, buildWelcomeSelect } = require('../onboarding');
const config = require('../config');

const LANG_BUTTON_ID = 'lang_select:';

/** Build the onboarding language picker row (used by /start). */
function buildLanguageRow(userId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${LANG_BUTTON_ID}${userId}:id`).setLabel('🇮🇩 Indonesia').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`${LANG_BUTTON_ID}${userId}:en`).setLabel('🇬🇧 English').setStyle(ButtonStyle.Secondary),
  );
}

function buildLanguageEmbed() {
  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('🌐 Choose Your Language / Pilih Bahasamu')
    .setDescription(
      'Pick the language you want Luneth to use for you. You can change it anytime with `/language`.\n\n' +
      'Pilih bahasa yang mau Luneth pakai untukmu. Bisa diganti kapan saja dengan `/language`.'
    );
}

module.exports = {
  buildLanguageRow,
  buildLanguageEmbed,

  data: new SlashCommandBuilder()
    .setName('language')
    .setDescription('🌐 Set your preferred language')
    .addStringOption((opt) =>
      opt.setName('set')
        .setDescription('en / id / english / indonesia')
        .setRequired(false)
        .addChoices(
          { name: '🇬🇧 English', value: 'en' },
          { name: '🇮🇩 Bahasa Indonesia', value: 'id' },
        )
    ),

  aliases: ['lang', 'bahasa', 'bhs'],

  async execute(interaction) {
    const rawChoice = interaction.options.getString('set');
    const trimmed = rawChoice ? rawChoice.trim() : '';

    if (trimmed) {
      const normalized = normalizeLang(trimmed);
      if (!normalized) {
        return interaction.reply({
          content: await t(interaction.user.id, 'lang.invalid', { list: '`indonesia` (`id`), `english` (`en`)' }),
          flags: 64,
        });
      }
      await setUserLang(interaction.user.id, normalized);
      return interaction.reply({
        content: await t(interaction.user.id, 'lang.set', { lang: LANG_LABELS[normalized] }),
        flags: 64,
      });
    }

    const langName = await t(interaction.user.id, 'lang.name');
    const label = Object.values(LANG_LABELS).find((v) => v.includes(langName)) || LANG_LABELS.en;
    return interaction.reply({ content: await t(interaction.user.id, 'lang.current', { lang: label }), flags: 64 });
  },

  // Onboarding picker. Returns true if handled.
  async handleComponent(interaction) {
    if (!interaction.isButton() || !interaction.customId.startsWith(LANG_BUTTON_ID)) return false;
    const [, userId, lang] = interaction.customId.split(':');
    if (interaction.user.id !== userId) {
      return interaction.reply({ content: await t(interaction.user.id, 'wordle.notOwner'), flags: 64 });
    }
    const normalized = normalizeLang(lang) || 'en';
    await setUserLang(userId, normalized);

    // First-time onboarding: create the account and grant the newbie role.
    const { isNew } = await getOrCreateUser(userId);
    let roleNote = '';
    const roleId = config.specialRoles?.newbieRoleId;
    if (isNew && roleId && interaction.guild) {
      try {
        const member = interaction.member ?? (await interaction.guild.members.fetch(userId));
        if (member && !member.roles.cache.has(roleId)) {
          await member.roles.add(roleId, 'Luneth onboarding completed');
        }
        roleNote = `\n${await t(userId, 'lang.roleGranted')}`;
      } catch (err) {
        console.warn('⚠️ Failed to grant newbie role:', err.message);
        roleNote = `\n${await t(userId, 'lang.roleFailed')}`;
      }
    }

    await interaction.reply({
      content: `${await t(userId, 'lang.set', { lang: LANG_LABELS[normalized] })}${roleNote}`,
      flags: 64,
    });

    // Send the beginner guide right after the language is chosen.
    const [activePrefix] = await getActivePrefixes(interaction.guild?.id, config.prefix, config.prefixAliases);
    await interaction
      .followUp({ embeds: [buildWelcomeEmbed(activePrefix, userId)], components: [buildWelcomeSelect(userId)] })
      .catch((e) => console.warn('⚠️ Welcome follow-up failed:', e.message));

    return true;
  },
};
