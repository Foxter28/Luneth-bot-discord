const { SlashCommandBuilder, EmbedBuilder, AttachmentBuilder } = require('discord.js');
const { getUser, getXpForLevel, MAX_LEVEL } = require('../database');
const { renderLevelCard } = require('../cardGenerator');
const { tSync: T, fmtNum } = require('../i18n');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('level')
    .setDescription('⭐ View your RPG level, XP progress card, and rewards')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Player to check (leave empty for yourself)').setRequired(false)
    ),
  aliases: ['lvl', 'rank', 'xp', 'profil', 'profile'],

  async execute(interaction) {
    const uid = interaction.user.id;
    await interaction.deferReply();

    const targetUser = interaction.options.getUser('user') || interaction.user;
    const user = await getUser(targetUser.id);

    const level = Math.max(1, user.level || 1);
    const currentXp = Math.max(0, user.xp || 0);
    const neededXp = getXpForLevel(level);

    const avatarUrl = targetUser.displayAvatarURL({ extension: 'png', size: 512, forceStatic: true });

    const cardBuffer = await renderLevelCard({
      username: targetUser.username,
      avatarUrl,
      level,
      currentXp,
      neededXp,
    });

    const file = new AttachmentBuilder(cardBuffer, { name: 'level-card.png' });

    const next10 = Math.ceil((level + 0.1) / 10) * 10;
    const isCentennial = next10 % 100 === 0;
    const milestoneText = level >= MAX_LEVEL
      ? T(uid, 'level.max')
      : isCentennial
      ? T(uid, 'level.nextMajor', { next: next10 })
      : T(uid, 'level.nextMinor', { next: next10 });

    const embed = new EmbedBuilder()
      .setColor(0x8e44ad)
      .setTitle(T(uid, 'level.cardTitle', { user: targetUser.username }))
      .setImage('attachment://level-card.png')
      .setDescription(
        `**Level:** \`${level}/${MAX_LEVEL}\` · **XP:** \`${fmtNum(uid, currentXp)} / ${fmtNum(uid, neededXp)}\`\n` +
          `-# ${milestoneText}`
      )
      .setFooter({ text: T(uid, 'level.footer', { user: interaction.user.username }) })
      .setTimestamp();

    return interaction.editReply({ embeds: [embed], files: [file] });
  },
};
