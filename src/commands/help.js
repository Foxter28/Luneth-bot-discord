const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  PermissionFlagsBits,
} = require('discord.js');
const config = require('../config');
const { getActivePrefixes } = require('../database');
const { tSync: T, fmtNum } = require('../i18n');

function getCommandInfo(userId = null) {
  const restoreCost = fmtNum(userId, config.streak.restoreCost);
  return [
    { name: 'start', category: 'economy', emoji: '🚀', usage: 'start', desc: T(userId, 'help.start') },
    { name: 'coin', category: 'economy', emoji: '💰', usage: 'coin [user]', desc: T(userId, 'help.coin') },
    {
      name: 'daily',
      category: 'economy',
      emoji: '🎁',
      usage: 'daily',
      desc: T(userId, 'help.daily', { amount: fmtNum(userId, config.dailyAmount), coin: config.currencyName }),
      note: T(userId, 'help.dailyNote', { hours: config.dailyCooldownHours }),
    },
    {
      name: 'work',
      category: 'economy',
      emoji: '🧭',
      usage: 'work [dungeon:forest|mine|ruins|abyss]',
      desc: T(userId, 'help.work'),
      note: T(userId, 'help.workNote', { minutes: config.workCooldownMinutes }),
    },
    { name: 'leaderboard', category: 'economy', emoji: '🏆', usage: 'leaderboard', desc: T(userId, 'help.leaderboard') },
    { name: 'level', category: 'economy', emoji: '⭐', usage: 'level [user]', desc: T(userId, 'help.level') },
    {
      name: 'transfer',
      category: 'economy',
      emoji: '💸',
      usage: 'transfer user:<@user> amount:<n>',
      desc: T(userId, 'help.transfer'),
      note: T(userId, 'help.transferNote'),
    },
    { name: 'language', category: 'economy', emoji: '🌐', usage: 'language [set:en|id]', desc: T(userId, 'help.language'), note: 'Prefix: lulanguage indonesia / english' },
    { name: 'shop', category: 'shop', emoji: '🛒', usage: 'shop', desc: T(userId, 'help.shop') },
    { name: 'inventory', category: 'shop', emoji: '🎒', usage: 'inventory', desc: T(userId, 'help.inventory') },
    { name: 'iteminfo', category: 'shop', emoji: '🔍', usage: 'iteminfo item:<name_or_id>', desc: T(userId, 'help.iteminfo') },
    { name: 'buy', category: 'shop', emoji: '🛒', usage: 'buy item:<name_or_id> [quantity]', desc: T(userId, 'help.buy') },
    {
      name: 'customrole',
      category: 'shop',
      emoji: '✨',
      usage: 'customrole buy name:<name> color1:<hex> color2:<hex>',
      desc: T(userId, 'help.customrole'),
      note: T(userId, 'help.customroleNote'),
    },
    { name: 'coinflip', category: 'gambling', emoji: '🪙', usage: 'coinflip bet:<n> choice:<heads/tails>', desc: T(userId, 'help.coinflip') },
    { name: 'bomber', category: 'gambling', emoji: '💣', usage: 'bomber amount:<bet>', desc: T(userId, 'help.bomber') },
    { name: 'slots', category: 'gambling', emoji: '🎰', usage: 'slots bet:<n>', desc: T(userId, 'help.slots') },
    { name: 'give', category: 'admin', emoji: '🎟️', usage: 'give user:<u> amount:<n>', desc: T(userId, 'help.give'), note: T(userId, 'help.adminOnly') },
    { name: 'giveaway', category: 'admin', emoji: '🎉', usage: 'giveaway create | list | cancel', desc: T(userId, 'help.giveaway'), note: T(userId, 'help.adminOnly') },
    { name: 'gambling', category: 'gambling', emoji: '🎲', usage: 'gambling', desc: T(userId, 'help.gambling'), note: T(userId, 'help.gamblingNote') },
    { name: 'prefix', category: 'admin', emoji: '⚙️', usage: 'prefix symbol:<...>', desc: T(userId, 'help.prefix'), note: T(userId, 'help.adminOnly') },
    { name: 'maintenance', category: 'admin', emoji: '🛠️', usage: 'maintenance [status:on|off]', desc: T(userId, 'help.maintenance'), note: T(userId, 'help.adminOnly') },
    { name: 'panel', category: 'admin', emoji: '🎛️', usage: 'panel send | list | preview | reload', desc: T(userId, 'help.panel'), note: T(userId, 'help.adminOnly') },
    { name: 'promote', category: 'admin', emoji: '📢', usage: 'promote voice [channel] [message]', desc: T(userId, 'help.promote'), note: T(userId, 'help.adminOnly') },
    { name: 'activity', category: 'admin', emoji: '🎮', usage: 'activity create [game] [channel]', desc: T(userId, 'help.activity'), note: T(userId, 'help.activityNote') },
    { name: 'open', category: 'shop', emoji: '🗝️', usage: 'open crate:<crate_id>', desc: T(userId, 'help.open'), note: T(userId, 'help.openNote') },
    { name: 'craft', category: 'adventure', emoji: '⚒️', usage: 'craft item:<id>', desc: T(userId, 'help.craft') },
    { name: 'scramble', category: 'games', emoji: '🔤', usage: 'scramble', desc: T(userId, 'help.scramble') },
    { name: 'wordle', category: 'games', emoji: '🟩', usage: 'wordle [guess] | wordle stats | wordle leaderboard | wordle salary', desc: T(userId, 'help.wordle'), note: T(userId, 'help.wordleNote') },
    { name: 'recipes', category: 'adventure', emoji: '📜', usage: 'recipes', desc: T(userId, 'help.recipes') },
    { name: 'equip', category: 'adventure', emoji: '🎽', usage: 'equip', desc: T(userId, 'help.equip') },
    { name: 'battle', category: 'adventure', emoji: '⚔️', usage: 'battle', desc: T(userId, 'help.battle'), note: T(userId, 'help.battleNote') },
    { name: 'mine', category: 'adventure', emoji: '⛏️', usage: 'mine [ore] | mine status', desc: T(userId, 'help.mine'), note: T(userId, 'help.mineNote') },
    { name: 'quest', category: 'economy', emoji: '📜', usage: 'quest [view|claim]', desc: T(userId, 'help.quest'), note: T(userId, 'help.questNote') },
    { name: 'sell', category: 'shop', emoji: '💰', usage: 'sell item:<id> [quantity] | sell category:all', desc: T(userId, 'help.sell') },
    { name: 'trade', category: 'shop', emoji: '🔄', usage: 'trade create | list | cancel | offer', desc: T(userId, 'help.market') },
    { name: 'streakleaderboard', category: 'economy', emoji: '🏆', usage: 'streakleaderboard', desc: T(userId, 'help.streakLb'), note: 'Alias prefix: luslb' },
    { name: 'restore', category: 'economy', emoji: '💸', usage: 'restore streak', desc: T(userId, 'help.restore', { cost: restoreCost, coin: config.currencyName }), note: 'Alias prefix: lurestore streak · lurecoverystreak · lu restore streak' },
    { name: 'reward', category: 'admin', emoji: '🎁', usage: 'reward create amount:<koin> [duration:<angka>] [unit:minutes|hours] [message:<ucapan>] | reward cancel', desc: T(userId, 'help.reward'), note: 'Admin only · duration = menit/jam sesuai unit · prefix: lureward create 5000 30 minutes <ucapan>' },
    { name: 'ai', category: 'admin', emoji: '🤖', usage: 'ai off [channel] | ai on [channel] | ai list | ai status <on|off>', desc: T(userId, 'help.ai'), note: 'Admin only · kelola channel aktif Luneth AI' },
    { name: 'streak', category: 'economy', emoji: '🔥', usage: 'streak setchannel | channel', desc: T(userId, 'help.streak'), note: 'Alias prefix: lustreak / lu streak' },
  ];
}

function getCategories(userId = null) {
  return {
    all: { label: T(userId, 'help.cat.all'), emoji: '✦', letter: '' },
    economy: { label: T(userId, 'help.cat.economy'), emoji: '<:economy:1547167467896307733>', letter: 'E' },
    shop: { label: T(userId, 'help.cat.shop'), emoji: '<:shop:1547167662658953306>', letter: 'S' },
    adventure: { label: T(userId, 'help.cat.adventure'), emoji: '<:adventure:1547167417887752192>', letter: 'Ad' },
    gambling: { label: T(userId, 'help.cat.gambling'), emoji: '<:gambling:1547167541791563797>', letter: 'G' },
    games: { label: T(userId, 'help.cat.games'), emoji: '<:games:1547167596741398528>', letter: 'M' },
    admin: { label: T(userId, 'help.cat.admin'), emoji: '<:admin:1547167312757399552>', letter: 'A' },
  };
}

function visibleCommands(isAdmin, userId = null) {
  const all = getCommandInfo(userId);
  if (isAdmin) return all;
  return all.filter((c) => c.category !== 'admin');
}

function visibleCategories(isAdmin, userId = null) {
  const cats = Object.entries(getCategories(userId)).filter(([key]) => key !== 'all');
  if (!isAdmin) return cats.filter(([key]) => key !== 'admin');
  return cats;
}

function getEssentialCommands(userId = null) {
  return [
    { emoji: '🚀', usage: 'start', desc: T(userId, 'help.ess.start') },
    { emoji: '💰', usage: 'coin', desc: T(userId, 'help.ess.coin') },
    { emoji: '🎁', usage: 'daily', desc: T(userId, 'help.ess.daily', { amount: fmtNum(userId, config.dailyAmount), coin: config.currencyName }) },
    { emoji: '🧭', usage: 'work', desc: T(userId, 'help.ess.work') },
    { emoji: '⛏️', usage: 'mine', desc: T(userId, 'help.ess.mine') },
    { emoji: '🛒', usage: 'shop', desc: T(userId, 'help.ess.shop') },
    { emoji: '🎽', usage: 'equip', desc: T(userId, 'help.ess.equip') },
    { emoji: '⚔️', usage: 'battle', desc: T(userId, 'help.ess.battle') },
    { emoji: '🪙', usage: 'coinflip <bet> <choice>', desc: T(userId, 'help.ess.coinflip') },
  ];
}

function formatCommandBlock(c, i) {
  const note = c.note ? `\n> *${c.note}*` : '';
  return `**${i + 1}.** ${c.emoji} **/${c.usage}**\n> ${c.desc}${note}`;
}

function buildEmbed(category, activePrefix, isAdmin = false, userId = null) {
  const catsMap = getCategories(userId);
  const catMeta = catsMap[category];

  const intro = T(userId, 'help.intro', { prefix: activePrefix });
  const commands = visibleCommands(isAdmin, userId);
  const categories = visibleCategories(isAdmin, userId);
  let body;
  let totalCount;

  if (category === 'all') {
    const essentialsBlock = getEssentialCommands(userId)
      .map((c, i) => `**${i + 1}.** ${c.emoji} **/${c.usage}**\n> ${c.desc}`)
      .join('\n\n');

    const catOverview = categories
      .map(([key, meta]) => {
        const count = commands.filter((c) => c.category === key).length;
        return `> ${meta.emoji} **${meta.label}** — ${T(userId, 'help.catCount', { count })}`;
      })
      .join('\n');

    body =
      `${T(userId, 'help.essentials')}\n\n` +
      essentialsBlock +
      `\n\n${T(userId, 'help.browseCats')}\n` +
      catOverview;

    totalCount = commands.length;
  } else {
    const items = commands.filter((c) => c.category === category);
    body = `## ${catMeta.emoji} ${catMeta.label}\n\n` + items.map((c, i) => formatCommandBlock(c, i)).join('\n\n');
    totalCount = items.length;
  }

  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(T(userId, 'help.title'))
    .setDescription(`${T(userId, 'help.heading')}\n${intro}\n\n${body}`)
    .setFooter({ text: T(userId, 'help.footer', { count: totalCount }) });
}

function buildSelectRow(selectedCategory, isAdmin = true, userId = null) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId('help_category_select')
    .setPlaceholder(T(userId, 'help.placeholder'))
    .addOptions(
      visibleCategories(isAdmin, userId).map(([value, meta]) => ({
        label: meta.letter ? `${meta.letter}. ${meta.label}` : meta.label,
        emoji: meta.emoji,
        value,
        default: value === selectedCategory,
      }))
    );

  return new ActionRowBuilder().addComponents(menu);
}

module.exports = {
  data: new SlashCommandBuilder().setName('help').setDescription('See all available commands'),
  aliases: ['h', 'bantuan', 'tolong', 'commands', 'cmd'],

  buildEmbed,
  buildSelectRow,

  async execute(interaction) {
    const isAdmin = !!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
    const [activePrefix] = await getActivePrefixes(interaction.guild?.id, config.prefix, config.prefixAliases);
    await interaction.reply({
      embeds: [buildEmbed('all', activePrefix, isAdmin, interaction.user.id)],
      components: [buildSelectRow('all', isAdmin, interaction.user.id)],
    });
  },
};
