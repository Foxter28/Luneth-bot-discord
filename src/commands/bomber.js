const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const { getUser, updateBalance } = require('../database');
const config = require('../config');
const { tSync: T, fmtNum } = require('../i18n');

const activeGames = new Map();
const MULTIPLIERS_3MINES = [1.0, 1.4, 2.0, 3.2, 5.5, 12.0, 35.0];

function generateMinePositions(totalTiles = 9, numMines = 3) {
  const positions = new Set();
  while (positions.size < numMines) {
    positions.add(Math.floor(Math.random() * totalTiles));
  }
  return positions;
}

function calculatePayout(bet, safeRevealedCount) {
  const mult = MULTIPLIERS_3MINES[safeRevealedCount] || 1.0;
  return Math.floor(bet * mult);
}

function getNextPayout(bet, safeRevealedCount) {
  const nextMult = MULTIPLIERS_3MINES[safeRevealedCount + 1] || MULTIPLIERS_3MINES[safeRevealedCount];
  return {
    amount: Math.floor(bet * nextMult),
    multiplier: nextMult.toFixed(2),
  };
}

function buildGridComponents(game, showAll = false, uid = null) {
  const rows = [];
  for (let r = 0; r < 3; r++) {
    const row = new ActionRowBuilder();
    for (let c = 0; c < 3; c++) {
      const idx = r * 3 + c;
      const isRevealed = game.revealed.has(idx);
      const isMine = game.minePositions.has(idx);

      const btn = new ButtonBuilder().setCustomId(`bomber_tile_${idx}`);

      if (showAll) {
        btn.setDisabled(true);
        if (isMine) btn.setEmoji('💣').setStyle(ButtonStyle.Danger);
        else if (isRevealed) btn.setEmoji('💎').setStyle(ButtonStyle.Success);
        else btn.setEmoji('🪙').setStyle(ButtonStyle.Secondary);
      } else if (isRevealed) {
        btn.setEmoji('💎').setStyle(ButtonStyle.Success).setDisabled(true);
      } else {
        btn.setLabel('?').setStyle(ButtonStyle.Secondary);
      }
      row.addComponents(btn);
    }
    rows.push(row);
  }

  const cashOutDisabled = showAll || game.revealed.size === 0;
  const currentPayout = calculatePayout(game.bet, game.revealed.size);
  const cashRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('bomber_cashout')
      .setLabel(T(uid, 'bomber.cashoutBtn', { payout: fmtNum(uid, currentPayout), coin: config.currencyName }))
      .setStyle(ButtonStyle.Success)
      .setDisabled(cashOutDisabled)
  );

  rows.push(cashRow);
  return rows;
}

function buildGameEmbed(username, game, status = 'playing', uid = null) {
  const currentPayout = calculatePayout(game.bet, game.revealed.size);
  const currentMult = (MULTIPLIERS_3MINES[game.revealed.size] || 0.0).toFixed(2);
  const next = getNextPayout(game.bet, game.revealed.size);

  let title = T(uid, 'bomber.titleStart', { user: username });
  let color = 0x5865f2;

  if (status === 'win') {
    title = T(uid, 'bomber.titleWin', { user: username, payout: fmtNum(uid, currentPayout), coin: config.currencyName });
    color = 0x2ecc71;
  } else if (status === 'lose') {
    title = T(uid, 'bomber.titleLose', { user: username, bet: fmtNum(uid, game.bet), coin: config.currencyName });
    color = 0xe74c3c;
  }

  const nextStr = status === 'playing' ? T(uid, 'bomber.next', { amount: fmtNum(uid, next.amount), mult: next.multiplier }) : '';
  const desc = T(uid, 'bomber.desc', {
    bet: fmtNum(uid, game.bet),
    payout: fmtNum(uid, currentPayout),
    mult: currentMult,
    next: nextStr,
  });

  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(desc);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('bomber')
    .setDescription('💣 Mines game — find diamonds, avoid bombs, and cash out anytime!')
    .addStringOption((opt) =>
      opt.setName('amount').setDescription('Amount of coins to bet (or "all")').setRequired(true)
    ),

  aliases: ['mines', 'minegame', 'bomb', 'bom'],
  MAX_BET: 10000,

  async execute(interaction) {
    const userId = interaction.user.id;
    if (activeGames.has(userId)) {
      return interaction.reply({ content: T(userId, 'bomber.active'), flags: 64 });
    }

    const rawBet = String(
      interaction.options.getString('amount') ||
      interaction.options.getString('bet') ||
      ''
    ).trim();

    const user = await getUser(userId);
    const MAX_BET = 10000;

    let bet = 0;
    if (rawBet.toLowerCase() === 'all') {
      bet = Math.min(MAX_BET, user.balance);
    } else {
      bet = parseInt(rawBet.replace(/\./g, ''), 10);
    }

    if (Number.isNaN(bet) || bet <= 0) {
      return interaction.reply({
        content: T(userId, 'bomber.badBet', { prefix: config.prefixAliases[0] || 'lu' }),
        flags: 64,
      });
    }

    if (bet > MAX_BET) {
      return interaction.reply({
        content: T(userId, 'bomber.maxBet', { max: fmtNum(userId, MAX_BET), coin: config.currencyName }),
        flags: 64,
      });
    }

    if (user.balance < bet) {
      return interaction.reply({
        content: T(userId, 'bomber.noBal', { bal: fmtNum(userId, user.balance), bet: fmtNum(userId, bet), coin: config.currencyName }),
        flags: 64,
      });
    }

    await updateBalance(userId, -bet);

    const game = {
      userId,
      bet,
      minesCount: 3,
      minePositions: generateMinePositions(9, 3),
      revealed: new Set(),
      gameOver: false,
    };

    activeGames.set(userId, game);

    const embed = buildGameEmbed(interaction.user.username, game, 'playing', userId);
    const components = buildGridComponents(game, false, userId);

    await interaction.reply({ embeds: [embed], components });
  },

  async handleComponent(interaction) {
    const customId = interaction.customId;
    if (!customId.startsWith('bomber_')) return false;

    const userId = interaction.user.id;
    const game = activeGames.get(userId);

    if (!game) {
      return interaction.reply({ content: T(userId, 'bomber.notYours'), flags: 64 });
    }

    try {
      await interaction.deferUpdate();
    } catch (err) {
      console.error('❌ Failed to defer bomber component:', err);
      return true;
    }

    if (customId === 'bomber_cashout') {
      if (game.revealed.size === 0) return true;
      activeGames.delete(userId);

      const winnings = calculatePayout(game.bet, game.revealed.size);
      await updateBalance(userId, winnings);

      await interaction.editReply({
        embeds: [buildGameEmbed(interaction.user.username, game, 'win', userId)],
        components: buildGridComponents(game, true, userId),
      });
      return true;
    }

    if (customId.startsWith('bomber_tile_')) {
      const tileIdx = parseInt(customId.replace('bomber_tile_', ''), 10);
      if (game.revealed.has(tileIdx)) return true;

      if (game.minePositions.has(tileIdx)) {
        activeGames.delete(userId);
        await interaction.editReply({
          embeds: [buildGameEmbed(interaction.user.username, game, 'lose', userId)],
          components: buildGridComponents(game, true, userId),
        });
        return true;
      }

      game.revealed.add(tileIdx);

      if (game.revealed.size === 6) {
        activeGames.delete(userId);
        const winnings = calculatePayout(game.bet, 6);
        await updateBalance(userId, winnings);
        await interaction.editReply({
          embeds: [buildGameEmbed(interaction.user.username, game, 'win', userId)],
          components: buildGridComponents(game, true, userId),
        });
        return true;
      }

      await interaction.editReply({
        embeds: [buildGameEmbed(interaction.user.username, game, 'playing', userId)],
        components: buildGridComponents(game, false, userId),
      });
      return true;
    }

    return true;
  },
};
