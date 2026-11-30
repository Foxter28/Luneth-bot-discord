const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { getLeaderboard, deleteUser } = require('../database');
const config = require('../config');
const { tSync: T, fmtNum } = require('../i18n');

// Emoji ranks: top rank uses custom crown emote <:crown:1546422532117102593>, followed by medals and chip numbers
const RANK_EMOJI = ['<:crown:1546422532117102593>', '🥈', '🥉', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

// Sync ⚜️ Luneth Patron role automatically to #1 top leaderboard user
async function syncTopRole(guild, topUserId) {
  if (!guild || !topUserId) return;
  const patronRoleId = config.specialRoles?.lunethPatronRoleId;
  if (!patronRoleId) return;

  try {
    const role = guild.roles.cache.get(patronRoleId);
    if (!role) return;

    // 1. Remove role from all other members currently holding it
    for (const [memberId, member] of role.members) {
      if (memberId !== topUserId) {
        await member.roles.remove(patronRoleId, 'Lost #1 Leaderboard position').catch(() => {});
      }
    }

    // 2. Grant role to #1 user if they don't have it
    const topMember = await guild.members.fetch(topUserId).catch(() => null);
    if (topMember && !topMember.roles.cache.has(patronRoleId)) {
      await topMember.roles.add(patronRoleId, 'Ranked #1 on Luneth Economy Leaderboard');
    }
  } catch (err) {
    console.error('❌ Failed to sync Luneth Patron top role:', err.message);
  }
}

module.exports = {
  data: new SlashCommandBuilder().setName('leaderboard').setDescription('See the 10 richest users'),
  // Alias for prefix commands, so you don't have to type the long "lu leaderboard".
  // "lu" + "lb" = "lulb". Doesn't affect slash commands (still "/leaderboard").
  aliases: ['lb', 'top', 'peringkat'],
  syncTopRole,

  async execute(interaction) {
    const uid = interaction.user.id;
    let top = [];

    if (interaction.guild) {
      const candidates = await getLeaderboard(50);
      for (const u of candidates) {
        if (top.length >= 10) break;
        const member = await interaction.guild.members.fetch(u.userId).catch(() => null);
        if (!member) {
          deleteUser(u.userId).catch(() => {});
          continue;
        }
        top.push(u);
      }
    } else {
      top = await getLeaderboard(10);
    }

    if (top.length === 0) {
      return interaction.reply(T(uid, 'lb.noData'));
    }

    if (interaction.guild && top[0]?.userId) {
      syncTopRole(interaction.guild, top[0].userId).catch(() => {});
    }

    const lines = top.map((u, i) => {
      const rank = RANK_EMOJI[i] ?? `\`#${i + 1}\``;
      const amount = `**${fmtNum(uid, u.balance)}** ${config.currencySymbol}`;

      if (i === 0) return `${rank}  __<@${u.userId}>__\n╰ ${amount}`;
      if (i < 3) return `${rank}  <@${u.userId}>\n╰ ${amount}`;
      return `${rank}  <@${u.userId}> — ${amount}`;
    });

    let selfLine = null;
    const selfIndexInTop = top.findIndex((u) => u.userId === uid);
    if (selfIndexInTop !== -1) {
      selfLine = T(uid, 'lb.top10', { rank: selfIndexInTop + 1 });
    } else {
      const wider = await getLeaderboard(100);
      const selfIndex = wider.findIndex((u) => u.userId === uid);
      if (selfIndex !== -1) {
        const selfData = wider[selfIndex];
        selfLine = T(uid, 'lb.self', { rank: selfIndex + 1, bal: fmtNum(uid, selfData.balance), symbol: config.currencySymbol });
      } else {
        selfLine = T(uid, 'lb.notIn');
      }
    }

    const description = [
      T(uid, 'lb.title'),
      T(uid, 'lb.subtitle', { coin: config.currencyName }),
      '',
      lines.join('\n\n'),
      ...(selfLine ? ['', selfLine] : []),
    ].join('\n');

    const embed = new EmbedBuilder()
      .setColor(0xf1c40f)
      .setDescription(description)
      .setFooter({ text: T(uid, 'lb.footer', { user: interaction.user.username }) })
      .setTimestamp();

    // Thumbnail of the #1 champion's avatar so the embed feels more "alive", not just text.
    try {
      const champion = await interaction.client.users.fetch(top[0].userId);
      embed.setThumbnail(champion.displayAvatarURL({ size: 256 }));
    } catch {
      // if fetching the avatar fails, the embed still renders normally without a thumbnail
    }

    // allowedMentions: parse [] -> <@id> mentions still render as clickable names,
    // but don't send notifications/pings. Important because this command can be spammed
    // (leaderboard called many times), so people in the top 10 shouldn't get ping spam.
    await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
  },
};