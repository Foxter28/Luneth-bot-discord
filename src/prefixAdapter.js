/**
 * Adapter to run slash commands (which use interaction.options.getX)
 * from plain prefix messages, e.g. "lu coinflip 100 heads" or "lulanguage indonesia".
 *
 * Supports all slash option types (STRING, INTEGER, NUMBER, BOOLEAN, USER, CHANNEL, ROLE),
 * subcommands (including auto-selecting when a command has only one subcommand), and
 * flexible text tokens.
 */
const { tSync: T } = require('./i18n');

// Slash command option types (from discord.js ApplicationCommandOptionType)
const OPTION_TYPE = {
  SUB_COMMAND: 1,
  SUB_COMMAND_GROUP: 2,
  STRING: 3,
  INTEGER: 4,
  BOOLEAN: 5,
  USER: 6,
  CHANNEL: 7,
  ROLE: 8,
  MENTIONABLE: 9,
  NUMBER: 10,
};

// Common Indonesian/short subcommand aliases -> canonical slash subcommand name
const SUB_ALIASES = {
  buat: 'create',
  bikin: 'create',
  daftar: 'list',
  lihat: 'list',
  batal: 'cancel',
  tawar: 'offer',
  kirim: 'send',
  pratinjau: 'preview',
  pasang: 'attach',
  muat: 'reload',
  beli: 'buy',
  suara: 'voice',
  atur: 'setchannel',
};

function hasRequiredPermission(message, command) {
  const json = typeof command.data.toJSON === 'function' ? command.data.toJSON() : command.data;
  const requiredPerms = json.default_member_permissions;
  if (!requiredPerms) return true;

  if (!message.member) return false;
  return message.member.permissions.has(BigInt(requiredPerms));
}

function parseBoolToken(token) {
  if (token === undefined || token === null) return null;
  const low = String(token).trim().toLowerCase();
  if (['true', 'yes', 'ya', 'iya', 'on', '1'].includes(low)) return true;
  if (['false', 'no', 'tidak', 'nggak', 'ga', 'off', '0'].includes(low)) return false;
  return null;
}

function parseNumericToken(token, isFloat = false) {
  if (token === undefined || token === null) return NaN;
  const s = String(token).trim();
  // Allow grouped thousands like "1.000" or "1,000" ONLY when strictly 3-digit groups
  const cleaned = /^-?\d{1,3}([.,]\d{3})+$/.test(s) ? s.replace(/[.,]/g, '') : s;
  if (isFloat) {
    return /^-?\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned) : NaN;
  }
  return /^-?\d+$/.test(cleaned) ? parseInt(cleaned, 10) : NaN;
}

function findInCache(cache, pred) {
  if (!cache) return null;
  if (typeof cache.find === 'function') return cache.find(pred) || null;
  if (typeof cache.values === 'function') {
    for (const item of cache.values()) {
      if (pred(item)) return item;
    }
  }
  return null;
}

function resolveUserToken(message, token) {
  if (!token) return null;
  const mentionMatch = token.match(/^<@!?(\d+)>$/u);
  const id = mentionMatch ? mentionMatch[1] : /^\d{15,22}$/.test(token) ? token : null;
  if (id) {
    return (
      message.mentions?.users?.get(id) ||
      message.guild?.members?.cache?.get(id)?.user ||
      message.client?.users?.cache?.get(id) ||
      null
    );
  }
  const clean = token.replace(/^@/, '').toLowerCase();
  if (!clean) return null;
  const member = findInCache(
    message.guild?.members?.cache,
    (m) => m.user?.username?.toLowerCase() === clean || m.displayName?.toLowerCase() === clean
  );
  if (member?.user) return member.user;
  return findInCache(message.client?.users?.cache, (u) => u.username?.toLowerCase() === clean);
}

function resolveChannelToken(message, token) {
  if (!token || !message.guild) return null;
  const mentionMatch = token.match(/^<#(\d+)>$/u);
  const id = mentionMatch ? mentionMatch[1] : /^\d{15,22}$/.test(token) ? token : null;
  if (id) {
    return message.mentions?.channels?.get(id) || message.guild.channels?.cache?.get(id) || null;
  }
  const clean = token.replace(/^#/, '').toLowerCase();
  return findInCache(message.guild.channels?.cache, (c) => c.name?.toLowerCase() === clean);
}

function resolveRoleToken(message, token) {
  if (!token || !message.guild) return null;
  const mentionMatch = token.match(/^<@&(\d+)>$/u);
  const id = mentionMatch ? mentionMatch[1] : /^\d{15,22}$/.test(token) ? token : null;
  if (id) {
    return message.mentions?.roles?.get(id) || message.guild.roles?.cache?.get(id) || null;
  }
  const clean = token.replace(/^@/, '').toLowerCase();
  return findInCache(message.guild.roles?.cache, (r) => r.name?.toLowerCase() === clean);
}

function looksLikeTokenForType(message, token, type) {
  if (token === undefined) return false;
  if (type === OPTION_TYPE.INTEGER) return !Number.isNaN(parseNumericToken(token, false));
  if (type === OPTION_TYPE.NUMBER) return !Number.isNaN(parseNumericToken(token, true));
  if (type === OPTION_TYPE.BOOLEAN) return parseBoolToken(token) !== null;
  if (type === OPTION_TYPE.USER) return Boolean(resolveUserToken(message, token) || /^<@!?\d+>$/.test(token));
  if (type === OPTION_TYPE.CHANNEL) return Boolean(resolveChannelToken(message, token) || /^<#\d+>$/.test(token));
  if (type === OPTION_TYPE.ROLE) return Boolean(resolveRoleToken(message, token) || /^<@&\d+>$/.test(token));
  return false;
}

function parseArgs(message, optionDefs, rawArgs) {
  const args = [...rawArgs];
  const values = {};
  const userId = message.author?.id;

  const isTailType = (t) =>
    t === OPTION_TYPE.INTEGER ||
    t === OPTION_TYPE.NUMBER ||
    t === OPTION_TYPE.USER ||
    t === OPTION_TYPE.CHANNEL ||
    t === OPTION_TYPE.ROLE ||
    t === OPTION_TYPE.BOOLEAN;

  let cursor = 0;
  for (let i = 0; i < optionDefs.length; i++) {
    const def = optionDefs[i];
    const remaining = args.slice(cursor);

    if (def.type === OPTION_TYPE.USER) {
      const token = remaining[0];
      const user = resolveUserToken(message, token);
      if (!user && def.required) {
        throw new Error(T(userId, 'prefix.userNotFound', { name: def.name }));
      }
      values[def.name] = user || null;
      if (token !== undefined) cursor += 1;
    } else if (def.type === OPTION_TYPE.CHANNEL) {
      const token = remaining[0];
      const ch = resolveChannelToken(message, token);
      if (ch) cursor += 1;
      else if (def.required) {
        throw new Error(T(userId, 'prefix.channelNotFound', { name: def.name }));
      }
      values[def.name] = ch || null;
    } else if (def.type === OPTION_TYPE.ROLE) {
      const token = remaining[0];
      const role = resolveRoleToken(message, token);
      if (role) cursor += 1;
      values[def.name] = role || null;
    } else if (def.type === OPTION_TYPE.BOOLEAN) {
      const token = remaining[0];
      const b = parseBoolToken(token);
      if (b !== null) cursor += 1;
      values[def.name] = b;
    } else if (def.type === OPTION_TYPE.INTEGER || def.type === OPTION_TYPE.NUMBER) {
      const isFloat = def.type === OPTION_TYPE.NUMBER;
      let token = null;
      if (remaining[0] !== undefined && !Number.isNaN(parseNumericToken(remaining[0], isFloat))) {
        token = remaining[0];
        cursor += 1;
      } else {
        for (let k = remaining.length - 1; k >= 0; k--) {
          if (!Number.isNaN(parseNumericToken(remaining[k], isFloat))) {
            token = remaining[k];
            args.splice(cursor + k, 1);
            break;
          }
        }
      }
      const num = parseNumericToken(token, isFloat);
      values[def.name] = Number.isNaN(num) ? null : num;
    } else {
      // STRING: join consecutive tokens, reserving trailing tokens that clearly belong
      // to following typed options (e.g. "lubuy lunar armor 5" -> item="lunar armor", qty=5).
      const laterTyped = optionDefs.slice(i + 1).filter((d) => isTailType(d.type));
      let joinEnd = remaining.length;

      if (laterTyped.length > 0 && remaining.length >= laterTyped.length) {
        // Reserve from the right while tokens match the trailing option types in order
        let reserved = 0;
        for (let tIdx = laterTyped.length - 1; tIdx >= 0; tIdx--) {
          const argIdx = remaining.length - 1 - reserved;
          if (argIdx < 0) break;
          if (looksLikeTokenForType(message, remaining[argIdx], laterTyped[tIdx].type)) {
            reserved++;
          } else {
            break;
          }
        }
        if (reserved === laterTyped.length) {
          joinEnd = Math.max(0, remaining.length - reserved);
        }
      } else if (i < optionDefs.length - 1 && optionDefs[i + 1]?.type === OPTION_TYPE.STRING && remaining.length > 1) {
        // If another STRING follows (e.g. customrole: name, color1, color2; coinflip: bet, choice),
        // reserve 1 token per following required STRING when enough tokens exist.
        const laterStrings = optionDefs.slice(i + 1).filter((d) => d.type === OPTION_TYPE.STRING && d.required);
        if (laterStrings.length > 0 && remaining.length > laterStrings.length) {
          joinEnd = remaining.length - laterStrings.length;
        } else if (optionDefs[i + 1]?.type === OPTION_TYPE.STRING && remaining.length === 2 && !optionDefs[i + 1].required) {
          // e.g. "lucoinflip 100 heads" or "lumine diamond status"
          const tail = remaining[1].toLowerCase();
          const nextChoices = (optionDefs[i + 1].choices || []).map((c) => String(c.value).toLowerCase());
          if (nextChoices.includes(tail)) joinEnd = 1;
        }
      }

      const rawStr = remaining.slice(0, joinEnd).join(' ');
      values[def.name] = rawStr === '' ? null : rawStr;
      cursor += joinEnd;
    }
  }

  return values;
}

function normalizeReplyPayload(payload) {
  if (typeof payload === 'string') return { content: payload };
  const { flags, ephemeral, fetchReply, ...rest } = payload;
  return rest;
}

/**
 * Build a fake interaction from a Message + the command to run.
 */
function buildFakeInteraction(message, command, parsedArgs = null) {
  const optionDefs = (command.data.options || []).map((opt) =>
    typeof opt.toJSON === 'function' ? opt.toJSON() : opt
  );

  const rawArgs = parsedArgs || message.content.trim().split(/\s+/).slice(1);
  const subcommands = optionDefs.filter((o) => o && o.type === OPTION_TYPE.SUB_COMMAND);
  const hasSubcommands = subcommands.length > 0;

  let resolvedSubName = null;
  let values = {};

  if (hasSubcommands) {
    const first = (rawArgs[0] || '').toLowerCase();
    const mapped = SUB_ALIASES[first] || first;
    let subDef = subcommands.find((o) => o.name === first || o.name === mapped);

    if (subDef) {
      resolvedSubName = subDef.name;
      values = parseArgs(message, subDef.options || [], rawArgs.slice(1));
    } else if (subcommands.length === 1) {
      // Single-subcommand commands (e.g. /set streak, /restore streak, /activity create, /promote voice, /customrole buy)
      // work even when the user omits the subcommand token in prefix mode.
      subDef = subcommands[0];
      resolvedSubName = subDef.name;
      values = parseArgs(message, subDef.options || [], rawArgs);
    } else {
      resolvedSubName = first || null;
      values = {};
    }
  } else {
    values = parseArgs(message, optionDefs, rawArgs);
  }

  let sentMessage = null;

  const fakeInteraction = {
    user: message.author,
    member: message.member,
    memberPermissions: message.member?.permissions,
    guild: message.guild,
    guildId: message.guild?.id || null,
    channel: message.channel,
    channelId: message.channel?.id || null,
    client: message.client,
    createdTimestamp: message.createdTimestamp,
    replied: false,
    deferred: false,
    inGuild: () => Boolean(message.guild),

    options: {
      getSubcommand: (required = true) => {
        if (!resolvedSubName && required) return '';
        return resolvedSubName || null;
      },
      getSubcommandGroup: () => null,
      getInteger: (name) => (values[name] === undefined ? null : values[name]),
      getNumber: (name) => (values[name] === undefined ? null : values[name]),
      getBoolean: (name) => (values[name] === undefined ? null : values[name]),
      getString: (name) => (values[name] === undefined ? null : values[name]),
      getUser: (name) => (values[name] === undefined ? null : values[name]),
      getMember: (name) => {
        const u = values[name];
        return u && message.guild ? message.guild.members?.cache?.get(u.id) || null : null;
      },
      getChannel: (name) => (values[name] === undefined ? null : values[name]),
      getRole: (name) => (values[name] === undefined ? null : values[name]),
      getMentionable: (name) => (values[name] === undefined ? null : values[name]),
    },

    reply: async (payload) => {
      sentMessage = await message.reply(normalizeReplyPayload(payload));
      fakeInteraction.replied = true;
      return sentMessage;
    },

    deferReply: async () => {
      if (!sentMessage) {
        sentMessage = await message.reply('\u200B');
        fakeInteraction.deferred = true;
      }
      return sentMessage;
    },

    deferUpdate: async () => {},

    editReply: async (payload) => {
      if (!sentMessage) {
        sentMessage = await message.reply(normalizeReplyPayload(payload));
        return sentMessage;
      }
      return sentMessage.edit(normalizeReplyPayload(payload));
    },

    followUp: async (payload) => {
      return message.channel.send(normalizeReplyPayload(payload));
    },

    fetchReply: async () => sentMessage,

    deleteReply: async () => {
      if (sentMessage) await sentMessage.delete().catch(() => {});
    },
  };

  return fakeInteraction;
}

module.exports = { buildFakeInteraction, hasRequiredPermission, OPTION_TYPE };
