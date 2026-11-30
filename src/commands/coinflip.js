const { SlashCommandBuilder } = require('discord.js');
const { getUser, updateBalance } = require('../database');
const config = require('../config');
const { MAX_BET, resolveBet } = require('./slots');
const { tSync: T, fmtNum } = require('../i18n');

function normalizeChoice(raw) {
  const c = String(raw || '').trim().toLowerCase();
  if (c === 't' || c === 'tail' || c === 'tails' || c === 'e' || c === 'ekor') return 'tails';
  if (c === 'h' || c === 'head' || c === 'heads' || c === 'k' || c === 'kepala') return 'heads';
  return null;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('coinflip')
    .setDescription('Coin flip bet')
    .addStringOption((opt) =>
      opt.setName('bet').setDescription('Bet amount, or "all" for max bet (150.000)').setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName('choice')
        .setDescription('Choose a coin side (defaults to heads)')
        .addChoices({ name: 'Heads', value: 'heads' }, { name: 'Tails', value: 'tails' })
    ),

  aliases: ['cf', 'koin'],
  MAX_BET,

  async execute(interaction) {
    const uid = interaction.user.id;
    let rawBet = interaction.options.getString('bet');
    let choice = interaction.options.getString('choice') || 'heads';

    const joined = String(rawBet || '').match(/^(.*?)\s+(\S+)$/);
    if (joined) {
      const tailChoice = normalizeChoice(joined[2]);
      if (tailChoice) {
        rawBet = joined[1].trim();
        choice = tailChoice;
      }
    }

    choice = normalizeChoice(choice) || 'heads';

    const user = await getUser(uid);
    const bet = resolveBet(rawBet, user.balance);

    if (bet <= 0) return interaction.reply({ content: T(uid, 'cf.badBet'), flags: 64 });
    if (bet > MAX_BET) {
      return interaction.reply({
        content: T(uid, 'cf.maxBet', { max: fmtNum(uid, MAX_BET), coin: config.currencyName }),
        flags: 64,
      });
    }
    if (user.balance < bet) {
      return interaction.reply({
        content: T(uid, 'cf.noBal', { bet: fmtNum(uid, bet), coin: config.currencyName }),
        flags: 64,
      });
    }

    const result = Math.random() < 0.5 ? 'heads' : 'tails';
    const win = result === choice;

    await interaction.reply(T(uid, 'cf.flipping', { emote: config.coinSpinEmote }));

    setTimeout(async () => {
      await updateBalance(uid, win ? bet : -bet);

      const payout = bet * 2;
      const outcome = win
        ? T(uid, 'cf.win', { payout: fmtNum(uid, payout), coin: config.currencyName })
        : T(uid, 'cf.lose', { bet: fmtNum(uid, bet), coin: config.currencyName });
      const allIn = rawBet === 'all' ? T(uid, 'cf.allIn', { bet: fmtNum(uid, bet), coin: config.currencyName }) : '';

      interaction
        .editReply(
          T(uid, 'cf.reveal', {
            emote: config.coinResultEmote,
            choice: T(uid, `cf.${choice}`),
            result: T(uid, `cf.${result}`),
            outcome,
            allIn,
          })
        )
        .catch((err) => {
          if (err.code === 10062 || err.code === 40060) {
            console.warn(`⚠️ Coinflip interaction expired before reveal (user: ${uid})`);
          } else {
            console.error('❌ Error while editing coinflip reply:', err);
          }
        });
    }, config.coinflipAnimationDelay);
  },
};
