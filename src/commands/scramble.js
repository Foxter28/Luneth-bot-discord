const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { updateBalance } = require('../database');
const config = require('../config');
const { tSync: T } = require('../i18n');

const WORDS = [
  'computer', 'discord', 'economy', 'luneth', 'scramble', 'giveaway', 'balance',
  'inventory', 'mountain', 'keyboard', 'sword', 'shield', 'dragon', 'potion',
  'dungeon', 'monster', 'diamond', 'emerald', 'sapphire', 'crystal', 'warrior',
  'wizard', 'magic', 'kingdom', 'village', 'quest', 'journey', 'treasure',
  'gold', 'silver', 'bronze', 'iron', 'steel', 'wood', 'stone', 'water',
  'fire', 'earth', 'wind', 'light', 'dark', 'sun', 'moon', 'star', 'planet',
];

function getDifficultyAndReward(word) {
  if (word.length <= 5) return { difficulty: 'Easy', reward: 50 };
  if (word.length <= 8) return { difficulty: 'Normal', reward: 100 };
  return { difficulty: 'Hard', reward: 200 };
}

function scrambleWord(word) {
  const arr = word.toUpperCase().split('');
  let scrambled;
  do {
    scrambled = [...arr];
    for (let i = scrambled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [scrambled[i], scrambled[j]] = [scrambled[j], scrambled[i]];
    }
  } while (scrambled.join('') === arr.join('') && arr.length > 1);

  return scrambled.join(' ');
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('scramble')
    .setDescription('Unscramble the letters to guess the word and win coins!'),
  aliases: ['acak', 'susunkata'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const word = WORDS[Math.floor(Math.random() * WORDS.length)];
    const scrambledChars = scrambleWord(word).split(' ').map((l) => `\`${l}\``).join(' ');
    const { reward } = getDifficultyAndReward(word);
    const solvedChars = word.toUpperCase().split('').map((l) => `\`${l}\``).join(' ');

    const initialDesc = T(uid, 'scramble.prompt', { chars: scrambledChars });
    const solvedDesc = T(uid, 'scramble.solvedHeader', { chars: solvedChars });

    const embed = new EmbedBuilder()
      .setColor(0x3498db)
      .setTitle(T(uid, 'scramble.title'))
      .setDescription(initialDesc);

    await interaction.reply({ embeds: [embed] });

    const filter = (m) => m.author.id === uid;
    try {
      const collected = await interaction.channel.awaitMessages({
        filter,
        max: 1,
        time: 15000,
        errors: ['time'],
      });

      const response = collected.first();
      const guess = response.content.trim().toLowerCase();

      if (guess === word.toLowerCase()) {
        await updateBalance(uid, reward);
        embed
          .setColor(0x2ecc71)
          .setDescription(`${solvedDesc}\n\n${T(uid, 'scramble.correct', { reward, coin: config.currencyName || 'Luneth Coins' })}`);
        await interaction.editReply({ embeds: [embed] });
      } else {
        embed.setColor(0xe74c3c).setDescription(`${solvedDesc}\n\n${T(uid, 'scramble.wrong')}`);
        await interaction.editReply({ embeds: [embed] });
      }

      try { await response.delete(); } catch {}
    } catch {
      embed.setColor(0xe67e22).setDescription(`${solvedDesc}\n\n${T(uid, 'scramble.timeout')}`);
      await interaction.editReply({ embeds: [embed] });
    }
  },
};
