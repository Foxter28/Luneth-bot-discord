const path = require('path');
const fs = require('fs');
const { SlashCommandBuilder, EmbedBuilder, AttachmentBuilder } = require('discord.js');
const { getQuest, setQuestClaimed, updateBalance, addItem } = require('../database');
const shopItems = require('../shopItems');
const config = require('../config');
const { tSync: T, fmtNum } = require('../i18n');

const QUEST_BONUS_ITEM = 'silver_ingot';
const QUEST_IMAGE_PATH = path.resolve(__dirname, '../../public/asset/quest.png');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('quest')
    .setDescription(':quest: View & claim your daily quest')
    .addStringOption((opt) =>
      opt
        .setName('action')
        .setDescription('Action: view (default) or claim reward')
        .setRequired(false)
        .addChoices(
          { name: '📜 View', value: 'view' },
          { name: '🎁 Claim', value: 'claim' }
        )
    ),
  aliases: ['q', 'quest', 'misi'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const rawAction = (interaction.options.getString('action') || 'view').toLowerCase().trim();
    const action = ['claim', 'klaim', 'ambil'].includes(rawAction) ? 'claim' : 'view';
    const quest = await getQuest(uid);

    const progressBar = (p, g) => {
      const filled = Math.round((p / g) * 10);
      return '▰'.repeat(filled) + '▱'.repeat(10 - filled);
    };

    const hasQuestImage = fs.existsSync(QUEST_IMAGE_PATH);
    const files = hasQuestImage ? [new AttachmentBuilder(QUEST_IMAGE_PATH, { name: 'quest.png' })] : [];
    const bonusItem = shopItems.find((i) => i.id === QUEST_BONUS_ITEM);
    const questLabel = T(uid, `quest.label.${quest.type}`);

    const statusLine = quest.claimed
      ? T(uid, 'quest.statusClaimed')
      : quest.progress >= quest.goal
      ? T(uid, 'quest.statusReady')
      : T(uid, 'quest.statusProgress');

    const embed = new EmbedBuilder()
      .setColor(0xf1c40f)
      .setTitle(T(uid, 'quest.title'))
      .setDescription(
        `**${questLabel}**\n\n` +
          `${progressBar(quest.progress, quest.goal)} **${quest.progress}/${quest.goal}**\n\n` +
          T(uid, 'quest.rewardLine', {
            reward: fmtNum(uid, quest.reward),
            coin: config.currencyName,
            item: bonusItem ? `${bonusItem.emoji} ${bonusItem.name}` : 'item',
          }) +
          `\n**Progress:** ${statusLine}`
      )
      .setFooter({ text: T(uid, 'quest.footer') });

    if (hasQuestImage) {
      embed.setThumbnail('attachment://quest.png');
    }

    if (action === 'claim') {
      if (quest.claimed) {
        return interaction.reply({ embeds: [embed.setFooter({ text: T(uid, 'quest.alreadyClaimed') })], files, flags: 64 });
      }
      if (quest.progress < quest.goal) {
        return interaction.reply({
          content: T(uid, 'quest.notDone', { progress: quest.progress, goal: quest.goal }),
          flags: 64,
        });
      }

      await updateBalance(uid, quest.reward);
      if (bonusItem) await addItem(uid, bonusItem.id, 1);
      await setQuestClaimed(uid);

      const xpGain = Math.floor(Math.random() * 101) + 100;
      const { addXp } = require('../database');
      const { createLevelUpEmbed } = require('../levelHelper');
      const levelResult = await addXp(uid, xpGain);

      const claimEmbed = new EmbedBuilder()
        .setColor(0x2ecc71)
        .setTitle(T(uid, 'quest.completeTitle'))
        .setDescription(
          T(uid, 'quest.claimedDesc', {
            reward: fmtNum(uid, quest.reward),
            coin: config.currencyName,
            item: bonusItem ? ` & **${bonusItem.emoji} ${bonusItem.name}**` : '',
            xp: xpGain,
            level: levelResult.newLevel,
          })
        )
        .setFooter({ text: T(uid, 'quest.claimedFooter') });

      if (hasQuestImage) {
        claimEmbed.setThumbnail('attachment://quest.png');
      }

      const embeds = [claimEmbed];
      const replyFiles = [...files];
      const levelUp = createLevelUpEmbed(levelResult, uid);
      if (levelUp) {
        embeds.push(levelUp.embed);
        if (levelUp.file) replyFiles.push(levelUp.file);
      }

      return interaction.reply({ embeds, files: replyFiles });
    }

    return interaction.reply({ embeds: [embed], files });
  },

  QUEST_BONUS_ITEM,
};
