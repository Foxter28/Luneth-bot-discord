const { SlashCommandBuilder } = require('discord.js');
const { getUser, updateBalance } = require('../database');
const config = require('../config');
const { tSync: T, fmtNum } = require('../i18n');

const MAX_BET = 150000;

function resolveBet(raw, balance) {
  if (typeof raw === 'string' && raw.toLowerCase() === 'all') {
    return Math.min(MAX_BET, balance);
  }
  const n = parseInt(raw, 10);
  return isNaN(n) ? 0 : n;
}

const SYMBOL_TABLE = [
  { emoji: '🍒', multiplier: 2, weight: 34 },
  { emoji: '🍋', multiplier: 3, weight: 26 },
  { emoji: '🍇', multiplier: 4, weight: 17 },
  { emoji: '⭐', multiplier: 6, weight: 11 },
  { emoji: '🌙', multiplier: 8, weight: 6 },
  { emoji: '💎', multiplier: 12, weight: 6 },
];

const SYMBOL_MULTIPLIERS = Object.fromEntries(SYMBOL_TABLE.map((s) => [s.emoji, s.multiplier]));

function randomSymbol() {
  const totalWeight = SYMBOL_TABLE.reduce((sum, s) => sum + s.weight, 0);
  let roll = Math.random() * totalWeight;
  for (const s of SYMBOL_TABLE) {
    roll -= s.weight;
    if (roll <= 0) return s.emoji;
  }
  return SYMBOL_TABLE[SYMBOL_TABLE.length - 1].emoji;
}

function randomColumn() {
  return [randomSymbol(), randomSymbol(), randomSymbol()];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isDeadInteractionError(err) {
  return err?.code === 10062 || err?.code === 40060;
}

function renderGrid(col0, col1, col2, statusLine) {
  const row = (r) => `[ ${col0[r]} ][ ${col1[r]} ][ ${col2[r]} ]`;
  const grid = [row(0), row(1), row(2)].join('\n');
  return `🎰 **SLOT MACHINE** 🎰\n\`\`\`\n${grid}\n\`\`\`\n${statusLine}`;
}

function getPaylines(col0, col1, col2, uid = null) {
  const grid = [
    [col0[0], col1[0], col2[0]],
    [col0[1], col1[1], col2[1]],
    [col0[2], col1[2], col2[2]],
  ];
  return [
    { name: T(uid, 'slots.line.top'), cells: grid[0] },
    { name: T(uid, 'slots.line.mid'), cells: grid[1] },
    { name: T(uid, 'slots.line.bot'), cells: grid[2] },
    { name: T(uid, 'slots.line.d1'), cells: [col0[0], col1[1], col2[2]] },
    { name: T(uid, 'slots.line.d2'), cells: [col0[2], col1[1], col2[0]] },
  ];
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('slots')
    .setDescription('Play the 3x3 slot machine (win with a horizontal or diagonal X line)')
    .addStringOption((opt) =>
      opt.setName('bet').setDescription('Bet amount, or "all" for max bet (150.000)').setRequired(true)
    ),

  aliases: ['s', 'slot'],
  SYMBOL_MULTIPLIERS,
  SYMBOL_TABLE,
  MAX_BET,
  resolveBet,

  async execute(interaction) {
    const uid = interaction.user.id;
    const rawBet = interaction.options.getString('bet');
    const user = await getUser(uid);
    const bet = resolveBet(rawBet, user.balance);

    if (bet <= 0) return interaction.reply({ content: T(uid, 'slots.badBet'), flags: 64 });
    if (bet > MAX_BET) {
      return interaction.reply({
        content: T(uid, 'slots.maxBet', { max: fmtNum(uid, MAX_BET), coin: config.currencyName }),
        flags: 64,
      });
    }
    if (user.balance < bet) return interaction.reply({ content: T(uid, 'slots.noBal'), flags: 64 });

    const finalCol0 = randomColumn();
    const finalCol1 = randomColumn();
    const finalCol2 = randomColumn();
    const rolling = T(uid, 'slots.rolling');

    try {
      await interaction.reply(renderGrid(randomColumn(), randomColumn(), randomColumn(), rolling));
      await sleep(450);
      await interaction.editReply(renderGrid(randomColumn(), randomColumn(), randomColumn(), rolling));
      await sleep(450);

      await interaction.editReply(renderGrid(finalCol0, randomColumn(), randomColumn(), rolling));
      await sleep(450);
      await interaction.editReply(renderGrid(finalCol0, randomColumn(), randomColumn(), rolling));
      await sleep(450);

      await interaction.editReply(renderGrid(finalCol0, finalCol1, randomColumn(), rolling));
      await sleep(450);
      await interaction.editReply(renderGrid(finalCol0, finalCol1, randomColumn(), rolling));
      await sleep(450);
    } catch (err) {
      if (isDeadInteractionError(err)) {
        console.warn('⚠️ /slots: interaction died mid-animation, cancelled without deducting balance.');
        return;
      }
      throw err;
    }

    const paylines = getPaylines(finalCol0, finalCol1, finalCol2, uid);
    const winningLines = paylines.filter((line) => line.cells[0] === line.cells[1] && line.cells[1] === line.cells[2]);

    const totalMultiplier = winningLines.reduce((sum, line) => sum + SYMBOL_MULTIPLIERS[line.cells[0]], 0);
    const winnings = Math.floor(bet * totalMultiplier) - bet;
    await updateBalance(uid, winnings);

    let resultText;
    if (winningLines.length > 0) {
      const lineDetails = winningLines
        .map((l) => `${l.name} (${l.cells[0]} ×${SYMBOL_MULTIPLIERS[l.cells[0]]})`)
        .join(', ');
      resultText = T(uid, 'slots.won', {
        lines: lineDetails,
        payout: fmtNum(uid, Math.floor(bet * totalMultiplier)),
        coin: config.currencyName,
      });
    } else {
      resultText = T(uid, 'slots.lost', { bet: fmtNum(uid, bet), coin: config.currencyName });
    }

    try {
      await interaction.editReply(renderGrid(finalCol0, finalCol1, finalCol2, T(uid, 'slots.stop')) + `\n${resultText}`);
    } catch (err) {
      if (isDeadInteractionError(err)) {
        console.warn('⚠️ /slots: failed to send the final result (interaction died), but the balance was already updated.');
        return;
      }
      throw err;
    }
  },
};
