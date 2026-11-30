const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const config = require('../config');
const { getActivePrefixes } = require('../database');
const { SYMBOL_TABLE, MAX_BET } = require('./slots');
const { tSync: T, fmtNum } = require('../i18n');

async function buildEmbed(interaction) {
  const guildId = interaction?.guild?.id;
  const uid = interaction?.user?.id || null;
  const [activePrefix] = await getActivePrefixes(guildId, config.prefix, config.prefixAliases);

  const totalWeight = SYMBOL_TABLE.reduce((sum, s) => sum + s.weight, 0);

  const fmtSymbol = (s) => {
    const chance = ((s.weight / totalWeight) * 100).toFixed(1).replace(/\.0$/, '');
    return `${s.emoji} **×${s.multiplier}** \`${chance}%\``;
  };

  const half = Math.ceil(SYMBOL_TABLE.length / 2);
  const common = SYMBOL_TABLE.slice(0, half).map(fmtSymbol).join('\n');
  const rare = SYMBOL_TABLE.slice(half).map(fmtSymbol).join('\n');

  let singleLine = 0;
  for (const s of SYMBOL_TABLE) singleLine += Math.pow(s.weight / totalWeight, 3);
  const pct = (n) => (n * 100).toFixed(2).replace(/\.?0+$/, '');
  const pJackpot = Math.pow(SYMBOL_TABLE[SYMBOL_TABLE.length - 1].weight / totalWeight, 3) * 100;

  return new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle(T(uid, 'gambling.title'))
    .setDescription(T(uid, 'gambling.desc'))
    .addFields(
      { name: T(uid, 'gambling.common'), value: common, inline: true },
      { name: T(uid, 'gambling.rare'), value: rare, inline: true },
      { name: T(uid, 'gambling.winRates'), value: T(uid, 'gambling.winRatesVal', { pct: pct(singleLine) }), inline: true },
      { name: T(uid, 'gambling.oneLine'), value: '**23.17%**', inline: true },
      { name: T(uid, 'gambling.twoLines'), value: '**4.00%**', inline: true },
      { name: T(uid, 'gambling.horizDiag'), value: '**2.84%**', inline: true },
      { name: T(uid, 'gambling.jackpot'), value: `**${pJackpot.toFixed(3)}%**`, inline: true },
      { name: T(uid, 'gambling.tryIt'), value: `\`${activePrefix}slots 100\``, inline: true },
      { name: T(uid, 'gambling.maxBet'), value: `**${fmtNum(uid, MAX_BET)} ${config.currencyName}**`, inline: true },

      { name: T(uid, 'gambling.cfTitle'), value: T(uid, 'gambling.cfVal'), inline: false },
      { name: T(uid, 'gambling.cfDefaultName'), value: T(uid, 'gambling.cfDefaultVal'), inline: true },
      { name: T(uid, 'gambling.tryIt'), value: `\`${activePrefix}coinflip 100\``, inline: true },
      { name: T(uid, 'gambling.maxBet'), value: `**${fmtNum(uid, MAX_BET)} ${config.currencyName}**`, inline: true },

      { name: T(uid, 'gambling.bomberTitle'), value: T(uid, 'gambling.bomberVal'), inline: false },
      { name: T(uid, 'gambling.multipliers'), value: '`1.4x` · `2.0x` · `3.2x` · `5.5x` · `12x` · `35x`', inline: true },
      { name: T(uid, 'gambling.tryIt'), value: T(uid, 'gambling.bomberTry', { prefix: activePrefix }), inline: true },
      { name: T(uid, 'gambling.maxBet'), value: `**${fmtNum(uid, 10000)} ${config.currencyName}**`, inline: true }
    );
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('gambling')
    .setDescription('Gambling info: slot payouts, coinflip & bomber rules'),

  aliases: ['g', 'judi'],
  buildEmbed,

  async execute(interaction) {
    await interaction.reply({ embeds: [await buildEmbed(interaction)] });
  },
};
