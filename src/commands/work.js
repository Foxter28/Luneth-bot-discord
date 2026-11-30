const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { getUser, getInventory, updateBalance, setLastWork, addItem, incrementQuest } = require('../database');
const shopItems = require('../shopItems');
const config = require('../config');
const { tSync: T, fmtNum } = require('../i18n');

// Dungeon pool — each is a themed "expedition" with its own reward range.
// rewardMin/Max are base before gear bonus.
const DUNGEONS = [
  {
    id: 'forest',
    name: '🌿 Whispering Forest',
    desc: 'Feral slimes and overgrown ruins guard scattered moonfern.',
    rewardMin: 60,
    rewardMax: 180,
    dropChance: 0.4,
    drops: ['moon_fern', 'moon_wood', 'stardust'],
  },
  {
    id: 'mine',
    name: '⛏️ Crystal Mines',
    desc: 'Dusty tunnels packed with frost crystals and silver ore.',
    rewardMin: 100,
    rewardMax: 300,
    dropChance: 0.45,
    drops: ['frost_crystal', 'silver_ingot', 'lunar_stone'],
  },
  {
    id: 'ruins',
    name: '🏛️ Moonlit Ruins',
    desc: 'Ancient Lunarian vaults — relics and silver blades await.',
    rewardMin: 160,
    rewardMax: 450,
    dropChance: 0.5,
    drops: ['moonstone', 'silver_blade', 'pocket_astrolabe', 'moon_bow'],
  },
  {
    id: 'abyss',
    name: '🌑 Silent Abyss',
    desc: 'Deep beyond the veil — high risk, the richest spoils.',
    rewardMin: 260,
    rewardMax: 700,
    dropChance: 0.55,
    drops: ['moonstone', 'magnetite', 'moon_bow', 'silver_blade', 'phoenix_plume'],
  },
];

function getStats(user, invMap) {
  const stats = { attack: 10, defense: 2 };
  for (const slot of ['weapon', 'armor', 'offhand']) {
    const itemId = user[slot];
    if (!itemId) continue;
    const item = shopItems.find((i) => i.id === itemId);
    if (!item?.equip) continue;
    if ((invMap.get(itemId) || 0) < 1) continue;
    stats.attack += item.equip.attack || 0;
    stats.defense += item.equip.defense || 0;
  }
  return stats;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('work')
    .setDescription('Embark on a dungeon expedition to earn coins')
    .addStringOption((opt) =>
      opt
        .setName('dungeon')
        .setDescription('Choose a dungeon (default: random)')
        .setRequired(false)
        .addChoices(
          { name: '🌿 Whispering Forest', value: 'forest' },
          { name: '⛏️ Crystal Mines', value: 'mine' },
          { name: '🏛️ Moonlit Ruins', value: 'ruins' },
          { name: '🌑 Silent Abyss', value: 'abyss' }
        )
    ),

  aliases: ['kerja', 'ekspedisi', 'expedition'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const user = await getUser(uid);
    const now = Date.now();
    const cooldown = config.workCooldownMinutes * 60 * 1000;
    const remaining = user.lastWork + cooldown - now;

    if (remaining > 0) {
      const minutes = Math.ceil(remaining / 60000);
      return interaction.reply(T(uid, 'work.cooldown', { minutes }));
    }

    const rawDungeon = (interaction.options.getString('dungeon') || '').toLowerCase().trim();
    let dungeon = null;
    if (rawDungeon) {
      dungeon = DUNGEONS.find(
        (d) =>
          d.id.toLowerCase() === rawDungeon ||
          d.name.toLowerCase().includes(rawDungeon) ||
          rawDungeon.includes(d.id)
      );
    }
    if (!dungeon) {
      dungeon = DUNGEONS[Math.floor(Math.random() * DUNGEONS.length)];
    }

    const invMap = new Map((await getInventory(uid)).map((r) => [r.itemId, r.quantity]));
    const stats = getStats(user, invMap);
    const gearPower = stats.attack + stats.defense;
    const bonusPct = Math.min(0.4, gearPower * 0.005);
    const base = Math.floor(Math.random() * (dungeon.rewardMax - dungeon.rewardMin + 1)) + dungeon.rewardMin;
    const earned = Math.floor(base * (1 + bonusPct));

    let droppedItem = null;
    if (Math.random() < dungeon.dropChance) {
      const dropId = dungeon.drops[Math.floor(Math.random() * dungeon.drops.length)];
      const item = shopItems.find((i) => i.id === dropId);
      if (item) {
        await addItem(uid, dropId, 1);
        droppedItem = item;
      }
    }

    await updateBalance(uid, earned);
    await setLastWork(uid, now);
    const questProg = await incrementQuest(uid, 'work');

    const xpEarned = Math.floor(Math.random() * 21) + 15;
    const { addXp } = require('../database');
    const { createLevelUpEmbed } = require('../levelHelper');
    const levelResult = await addXp(uid, xpEarned);

    const dungeonName = T(uid, `work.dungeon.${dungeon.id}.name`);
    const dungeonDesc = T(uid, `work.dungeon.${dungeon.id}.desc`);
    const bonusStr = bonusPct > 0 ? T(uid, 'work.gearBonus', { pct: Math.round(bonusPct * 100) }) : '';

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle(T(uid, 'work.title', { dungeon: dungeonName }))
      .setDescription(
        `> ${dungeonDesc}\n\n` +
          T(uid, 'work.gathered', { earned: fmtNum(uid, earned), coin: config.currencyName, bonus: bonusStr }) +
          `\n⭐ **+${xpEarned} XP** (Level ${levelResult.newLevel})\n\n` +
          (droppedItem ? T(uid, 'work.loot', { emoji: droppedItem.emoji, name: droppedItem.name }) : '') +
          (questProg
            ? T(uid, 'work.quest', {
                label: T(uid, `quest.label.${questProg.type}`),
                progress: questProg.progress,
                goal: questProg.goal,
              })
            : '') +
          `⚔️ Gear: 🗡️ATK ${stats.attack} · 🛡️DEF ${stats.defense}`
      )
      .setFooter({ text: T(uid, 'work.footer', { minutes: config.workCooldownMinutes }) });

    const embeds = [embed];
    const files = [];
    const levelUp = createLevelUpEmbed(levelResult, uid);
    if (levelUp) {
      embeds.push(levelUp.embed);
      if (levelUp.file) files.push(levelUp.file);
    }

    await interaction.reply({ embeds, files });
  },

  DUNGEONS,
  getStats,
};
