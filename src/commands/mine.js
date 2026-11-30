const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { addItem, updateBalance, getStamina, spendStamina, incrementQuest, STAMINA_MAX, STAMINA_REGEN_MS } = require('../database');
const shopItems = require('../shopItems');
const config = require('../config');
const { resolveItem } = require('../resolveItem');
const { tSync: T, fmtNum } = require('../i18n');

const STAMINA_COST = 10;

const ORE_TARGETS = {
  lunar_stone: { id: 'lunar_stone', label: '🪨 Lunar Stone', chance: 0.5, bonus: 0 },
  silver_ingot: { id: 'silver_ingot', label: '🔩 Silver Ingot', chance: 0.35, bonus: 0 },
  frost_crystal: { id: 'frost_crystal', label: '💠 Frost Crystal', chance: 0.4, bonus: 0 },
  moon_thread: { id: 'moon_thread', label: '🧵 Moonthread', chance: 0.3, bonus: 0 },
  magnetite: { id: 'magnetite', label: '🧲 Magnetite', chance: 0.25, bonus: 0 },
  moonstone: { id: 'moonstone', label: '🌙 Moonstone', chance: 0.2, bonus: 0 },
};

const GEN_DROPS = ['lunar_stone', 'silver_ingot', 'frost_crystal', 'moon_thread', 'magnetite', 'moonstone', 'potion_base'];

function getOreList() {
  return Object.values(ORE_TARGETS)
    .map((o) => {
      const item = shopItems.find((i) => i.id === o.id);
      return item ? `${o.label} (${item.price} ${config.currencyName})` : o.label;
    })
    .join(' · ');
}

function fmtStamina(stamina, uid = null) {
  const mins = Math.ceil(Math.max(0, (STAMINA_MAX - stamina) * STAMINA_REGEN_MS) / 60000);
  return `${stamina}/${STAMINA_MAX} (${mins > 0 ? T(uid, 'mine.fullIn', { mins }) : T(uid, 'mine.full')})`;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('mine')
    .setDescription('⛏️ Mine ores & materials using stamina')
    .addStringOption((opt) =>
      opt
        .setName('ore')
        .setDescription('Target a specific ore (default: random)')
        .setRequired(false)
        .addChoices(
          { name: '🪨 Lunar Stone', value: 'lunar_stone' },
          { name: '🔩 Silver Ingot', value: 'silver_ingot' },
          { name: '💠 Frost Crystal', value: 'frost_crystal' },
          { name: '🧵 Moonthread', value: 'moon_thread' },
          { name: '🧲 Magnetite', value: 'magnetite' },
          { name: '🌙 Moonstone', value: 'moonstone' }
        )
    )
    .addStringOption((opt) =>
      opt
        .setName('mode')
        .setDescription('Action: mine (default), or status to check stamina')
        .setRequired(false)
        .addChoices({ name: '⛏️ Mine', value: 'mine' }, { name: '📊 Status', value: 'status' })
    ),
  aliases: ['tambang', 'mining'],

  async execute(interaction) {
    const uid = interaction.user.id;
    let mode = (interaction.options.getString('mode') || 'mine').toLowerCase();
    let oreChoice = interaction.options.getString('ore');
    // Allow "lumine status" via prefix where "status" falls into the first string option ("ore")
    if (oreChoice && oreChoice.toLowerCase() === 'status') {
      mode = 'status';
      oreChoice = null;
    }

    if (mode === 'status') {
      const stamina = await getStamina(uid);
      const embed = new EmbedBuilder()
        .setColor(0x8b5a2b)
        .setTitle(T(uid, 'mine.statusTitle'))
        .setDescription(
          T(uid, 'mine.statusDesc', {
            stamina: fmtStamina(stamina, uid),
            cost: STAMINA_COST,
            ores: getOreList(),
            tip: oreChoice ? '' : T(uid, 'mine.statusTip'),
          })
        )
        .setFooter({ text: T(uid, 'mine.statusFooter') });
      return interaction.reply({ embeds: [embed] });
    }

    const spend = await spendStamina(uid, STAMINA_COST);
    if (!spend.ok) {
      return interaction.reply({
        content: T(uid, 'mine.noStamina', { have: spend.stamina, max: STAMINA_MAX }),
        flags: 64,
      });
    }

    let dropId;
    let targetInfo = null;
    let targetKey = oreChoice;
    if (oreChoice) {
      const resolved = resolveItem(oreChoice);
      if (resolved && ORE_TARGETS[resolved.id]) {
        targetKey = resolved.id;
      }
    }
    if (targetKey && ORE_TARGETS[targetKey]) {
      const tObj = ORE_TARGETS[targetKey];
      dropId = tObj.id;
      targetInfo = tObj;
    } else {
      dropId = GEN_DROPS[Math.floor(Math.random() * GEN_DROPS.length)];
    }
    const dropItem = shopItems.find((i) => i.id === dropId);

    const coins = Math.floor(Math.random() * 31) + 10;
    await updateBalance(uid, coins);

    const dropQty = oreChoice ? (Math.random() < 0.3 ? 2 : 1) : 1;
    if (dropItem) await addItem(uid, dropItem.id, dropQty);

    const quest = await incrementQuest(uid, 'mine');

    const xpGain = Math.floor(Math.random() * 21) + 20;
    const { addXp } = require('../database');
    const { createLevelUpEmbed } = require('../levelHelper');
    const levelResult = await addXp(uid, xpGain);

    const stamina = await getStamina(uid);
    const embed = new EmbedBuilder()
      .setColor(0x8b5a2b)
      .setTitle(T(uid, 'mine.title'))
      .setDescription(
        T(uid, 'mine.foundCoins', { coins: fmtNum(uid, coins), coin: config.currencyName }) +
          `\n⭐ **+${xpGain} XP** (Level ${levelResult.newLevel})\n` +
          (targetInfo ? T(uid, 'mine.targeted', { label: targetInfo.label }) : T(uid, 'mine.foundLabel')) +
          (dropItem ? `**${dropQty}x ${dropItem.emoji} ${dropItem.name}**\n` : T(uid, 'mine.nothing')) +
          `\n${T(uid, 'mine.staminaLeft', { stamina: fmtStamina(stamina, uid) })}\n` +
          (quest
            ? T(uid, 'mine.quest', {
                label: T(uid, `quest.label.${quest.type}`),
                progress: quest.progress,
                goal: quest.goal,
              })
            : '') +
          `\n${T(uid, 'mine.tipCraft')}`
      );

    const embeds = [embed];
    const files = [];
    const levelUp = createLevelUpEmbed(levelResult, uid);
    if (levelUp) {
      embeds.push(levelUp.embed);
      if (levelUp.file) files.push(levelUp.file);
    }

    await interaction.reply({ embeds, files });
  },

  STAMINA_COST,
  ORE_TARGETS,
  GEN_DROPS,
};
