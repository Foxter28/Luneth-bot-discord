const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const { getUser, getInventory, setEquip } = require('../database');
const shopItems = require('../shopItems');
const { tSync: T } = require('../i18n');

const SLOT_LABELS = {
  weapon: '⚔️ Weapon',
  armor: '🛡️ Armor',
  offhand: '🛡️ Off-hand',
};
const SLOTS = ['weapon', 'armor', 'offhand'];

function slotLabel(slot, uid = null) {
  return T(uid, `equip.slot.${slot}`);
}

function statLine(item, uid = null) {
  const e = item.equip;
  const parts = [];
  if (e.attack) parts.push(`🗡️ ATK **+${e.attack}**`);
  if (e.defense) parts.push(`🛡️ DEF **+${e.defense}**`);
  if (e.speed) parts.push(`💨 SPD **+${e.speed}**`);
  if (e.crit) parts.push(`💥 Crit **+${e.crit}%**`);
  return parts.join(' · ') || T(uid, 'equip.noStats');
}

function buildEquippedEmbed(user, invMap, uid = null) {
  const lines = [];

  for (const slot of SLOTS) {
    const itemId = user[slot];
    const item = itemId ? shopItems.find((i) => i.id === itemId) : null;
    const qty = itemId ? invMap.get(itemId) || 0 : 0;

    if (!item || qty < 1) {
      lines.push(`${slotLabel(slot, uid)}: **${T(uid, 'equip.emptySlot')}** _(${T(uid, 'equip.nothingEquipped')})_`);
    } else {
      lines.push(`${slotLabel(slot, uid)}: ${item.emoji} **${item.name}**\n-# ${statLine(item, uid)}`);
    }
  }

  return new EmbedBuilder()
    .setTitle(T(uid, 'equip.title'))
    .setColor(0x3498db)
    .setDescription(lines.join('\n\n'))
    .setFooter({ text: T(uid, 'equip.footer') });
}

function buildSlotButtons(activeSlot = null, uid = null) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('equip_tab_weapon')
      .setLabel(T(uid, 'equip.btn.weapon'))
      .setEmoji('⚔️')
      .setStyle(activeSlot === 'weapon' ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('equip_tab_armor')
      .setLabel(T(uid, 'equip.btn.armor'))
      .setEmoji('🛡️')
      .setStyle(activeSlot === 'armor' ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('equip_tab_offhand')
      .setLabel(T(uid, 'equip.btn.offhand'))
      .setEmoji('🪓')
      .setStyle(activeSlot === 'offhand' ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('equip_tab_overview')
      .setLabel(T(uid, 'equip.btn.overview'))
      .setEmoji('📋')
      .setStyle(!activeSlot ? ButtonStyle.Success : ButtonStyle.Secondary)
  );
}

function buildSlotItemSelect(slot, invMap, uid = null) {
  if (!slot) return null;
  const owned = shopItems.filter((i) => i.equip && i.equip.slot === slot && (invMap.get(i.id) || 0) > 0);
  if (owned.length === 0) return null;

  const options = owned.map((it) => ({
    label: `${it.name}`,
    value: it.id,
    emoji: it.emoji || undefined,
    description: statLine(it, uid).slice(0, 100),
  }));

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`equip_pick_${slot}`)
    .setPlaceholder(T(uid, 'equip.pickPlaceholder', { slot: slotLabel(slot, uid) }))
    .addOptions(options);

  return new ActionRowBuilder().addComponents(menu);
}

function buildSlotView(user, invMap, slot = null, uid = null) {
  const components = [buildSlotButtons(slot, uid)];

  let embed;
  if (!slot) {
    embed = buildEquippedEmbed(user, invMap, uid);
  } else {
    const owned = shopItems.filter((i) => i.equip && i.equip.slot === slot && (invMap.get(i.id) || 0) > 0);
    const currentEquippedId = user[slot];
    const currentEquipped = currentEquippedId ? shopItems.find((i) => i.id === currentEquippedId) : null;

    let itemsDesc = '';
    if (owned.length === 0) {
      itemsDesc = T(uid, 'equip.noneInSlot', { slot: slotLabel(slot, uid).toLowerCase() });
    } else {
      itemsDesc = owned
        .map((i) => {
          const isWorn = i.id === currentEquippedId;
          const badge = isWorn ? ' `[EQUIPPED]`' : '';
          return `> ${i.emoji} **${i.name}**${badge} \`x${invMap.get(i.id)}\`\n> -# ${statLine(i, uid)}`;
        })
        .join('\n\n');
    }

    embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle(T(uid, 'equip.slotTitle', { slot: slotLabel(slot, uid) }))
      .setDescription(
        T(uid, 'equip.current', {
          cur: currentEquipped ? `${currentEquipped.emoji} **${currentEquipped.name}**` : T(uid, 'equip.none'),
        }) + itemsDesc
      )
      .setFooter({ text: T(uid, 'equip.slotFooter') });

    const selectRow = buildSlotItemSelect(slot, invMap, uid);
    if (selectRow) components.push(selectRow);

    if (currentEquipped) {
      components.push(
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`equip_unequip_${slot}`)
            .setLabel(T(uid, 'equip.unequipBtn', { slot: slotLabel(slot, uid) }))
            .setStyle(ButtonStyle.Danger)
            .setEmoji('❌')
        )
      );
    }
  }

  return { embed, components };
}

function buildUnequipButtons(user, invMap, uid = null) {
  const buttons = [];
  for (const slot of SLOTS) {
    const itemId = user[slot];
    const item = itemId ? shopItems.find((i) => i.id === itemId) : null;
    const qty = itemId ? invMap.get(itemId) || 0 : 0;
    if (!item || qty < 1) continue;

    buttons.push(
      new ButtonBuilder()
        .setCustomId(`equip_unequip_${slot}`)
        .setLabel(T(uid, 'equip.unequipBtn', { slot: slotLabel(slot, uid) }))
        .setStyle(ButtonStyle.Danger)
        .setEmoji('❌')
    );
  }
  if (buttons.length === 0) return null;
  return new ActionRowBuilder().addComponents(buttons);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('equip')
    .setDescription('View or equip battle gear from your inventory'),
  aliases: ['gear', 'perlengkapan', 'pakai'],

  async execute(interaction) {
    const uid = interaction.user.id;
    const user = await getUser(uid);
    const invMap = new Map((await getInventory(uid)).map((r) => [r.itemId, r.quantity]));
    const { embed, components } = buildSlotView(user, invMap, null, uid);

    await interaction.reply({ embeds: [embed], components });
  },

  async handleComponent(interaction) {
    const customId = interaction.customId;
    const isTab = customId?.startsWith('equip_tab_');
    const isPick = customId?.startsWith('equip_pick_');
    const isUnequip = customId?.startsWith('equip_unequip_');

    if (!isTab && !isPick && !isUnequip) return false;

    const uid = interaction.user.id;
    try {
      await interaction.deferUpdate();
    } catch (err) {
      console.error('❌ Failed to defer equip:', err);
      return true;
    }

    const user = await getUser(uid);
    const invMap = new Map((await getInventory(uid)).map((r) => [r.itemId, r.quantity]));

    if (isTab) {
      const tab = customId.replace('equip_tab_', '');
      const activeSlot = tab === 'overview' ? null : tab;
      const { embed, components } = buildSlotView(user, invMap, activeSlot, uid);
      await interaction.editReply({ embeds: [embed], components, content: null });
      return true;
    }

    if (isUnequip) {
      const slot = customId.replace('equip_unequip_', '');
      if (!SLOTS.includes(slot)) return true;
      await setEquip(uid, slot, null);

      const freshUser = await getUser(uid);
      const freshInv = new Map((await getInventory(uid)).map((r) => [r.itemId, r.quantity]));
      const { embed, components } = buildSlotView(freshUser, freshInv, slot, uid);

      await interaction.editReply({
        embeds: [embed],
        components,
        content: T(uid, 'equip.unequipped', { slot: slotLabel(slot, uid) }),
      });
      return true;
    }

    if (isPick) {
      const slot = customId.replace('equip_pick_', '');
      const itemId = interaction.values?.[0];
      const item = shopItems.find((i) => i.id === itemId);

      if (!item?.equip || (invMap.get(itemId) || 0) < 1) {
        const { embed, components } = buildSlotView(user, invMap, slot, uid);
        await interaction.editReply({ embeds: [embed], components, content: T(uid, 'equip.notOwned') });
        return true;
      }

      await setEquip(uid, slot, itemId);

      const freshUser = await getUser(uid);
      const freshInv = new Map((await getInventory(uid)).map((r) => [r.itemId, r.quantity]));
      const { embed, components } = buildSlotView(freshUser, freshInv, slot, uid);

      await interaction.editReply({
        embeds: [embed],
        components,
        content: T(uid, 'equip.equipped', { emoji: item.emoji, name: item.name }),
      });
      return true;
    }

    return true;
  },

  buildEquippedEmbed,
  buildSlotButtons,
  buildUnequipButtons,
  SLOT_LABELS,
  statLine,
};
