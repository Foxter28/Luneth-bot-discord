/**
 * Runtime settings & command-info override store (persisted in global_settings).
 *
 * Keeps default values from src/config.js and src/locales/*.json intact so
 * anything edited from /admin survives restarts/deploys (Turso/SQLite) and can
 * always be reset back to defaults cleanly.
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');
const db = require('./database');
const i18n = require('./i18n');

const defaultEn = require('./locales/en.json');
const defaultId = require('./locales/id.json');

const CONFIG_KEY = 'override_config';
const LOCALE_KEY = (lang) => `override_locale:${lang}`;

// Snapshot of the unmodified config.js taken once at module load.
const DEFAULT_CONFIG = JSON.parse(JSON.stringify(config));

// Deep-replace `target` in-place from `source` so every module holding a
// reference to `require('./config')` sees updated values immediately.
function applyDeepInPlace(target, source) {
  for (const key of Object.keys(source)) {
    const val = source[key];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      if (!target[key] || typeof target[key] !== 'object' || Array.isArray(target[key])) {
        target[key] = {};
      }
      applyDeepInPlace(target[key], val);
    } else if (Array.isArray(val)) {
      target[key] = val.map((item) => (item && typeof item === 'object' ? { ...item } : item));
    } else {
      target[key] = val;
    }
  }
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

// Compute minimal diff between edited object and default object so only
// genuinely customized fields are stored in DB.
function diffConfig(current, defaults) {
  const out = {};
  for (const [k, defVal] of Object.entries(defaults)) {
    if (!(k in current)) continue;
    const curVal = current[k];
    if (isPlainObject(defVal) && isPlainObject(curVal)) {
      const sub = diffConfig(curVal, defVal);
      if (Object.keys(sub).length > 0) out[k] = sub;
    } else if (JSON.stringify(curVal) !== JSON.stringify(defVal)) {
      out[k] = curVal;
    }
  }
  return out;
}

// Validate & coerce incoming config payload against DEFAULT_CONFIG structure.
function sanitizeConfig(raw, defaults = DEFAULT_CONFIG) {
  const out = JSON.parse(JSON.stringify(defaults));
  if (!isPlainObject(raw)) return out;

  const walk = (dst, src, def) => {
    for (const [k, defVal] of Object.entries(def)) {
      if (!(k in src)) continue;
      const v = src[k];
      if (typeof defVal === 'number') {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) {
          throw new Error(`Nilai "${k}" harus berupa angka >= 0.`);
        }
        dst[k] = Math.round(n);
      } else if (typeof defVal === 'string') {
        const s = String(v ?? '').trim();
        if (!s && k === 'prefix') throw new Error('Prefix utama tidak boleh kosong.');
        dst[k] = s;
      } else if (Array.isArray(defVal)) {
        if (!Array.isArray(v)) throw new Error(`Field "${k}" harus berupa daftar.`);
        if (k === 'prefixAliases' || k === 'reminderRoleIds') {
          dst[k] = v.map((x) => String(x).trim()).filter(Boolean);
        } else if (k === 'reminderCron') {
          dst[k] = v.map((item) => {
            const hour = Math.max(0, Math.min(23, Math.floor(Number(item?.hour))));
            const minute = Math.max(0, Math.min(59, Math.floor(Number(item?.minute))));
            if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
              throw new Error('Jam/menit reminderCron tidak valid.');
            }
            return { hour, minute };
          });
        } else if (k === 'milestoneRoles') {
          dst[k] = v
            .map((item) => ({
              days: Math.max(1, Math.floor(Number(item?.days))),
              roleId: String(item?.roleId || '').trim(),
            }))
            .filter((item) => Number.isFinite(item.days) && item.roleId);
        }
      } else if (isPlainObject(defVal) && isPlainObject(v)) {
        walk(dst[k], v, defVal);
      }
    }
  };

  walk(out, raw, defaults);
  return out;
}

function safeParseJson(raw, fallback) {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

let loaded = false;
async function loadOverrides(force = false) {
  if (loaded && !force) return;
  const [rawCfg, rawId, rawEn] = await Promise.all([
    db.getSetting(CONFIG_KEY, null).catch(() => null),
    db.getSetting(LOCALE_KEY('id'), null).catch(() => null),
    db.getSetting(LOCALE_KEY('en'), null).catch(() => null),
  ]);

  // Reset to defaults first, then layer DB overrides cleanly.
  applyDeepInPlace(config, DEFAULT_CONFIG);
  const cfgOverrides = safeParseJson(rawCfg, {});
  try {
    const merged = sanitizeConfig(mergeDeep(DEFAULT_CONFIG, cfgOverrides));
    applyDeepInPlace(config, merged);
  } catch (err) {
    console.warn('⚠️ Failed to apply config overrides from DB:', err.message);
  }

  i18n.setLocaleOverrides('id', safeParseJson(rawId, {}));
  i18n.setLocaleOverrides('en', safeParseJson(rawEn, {}));
  loaded = true;
}

function mergeDeep(base, patch) {
  const out = JSON.parse(JSON.stringify(base));
  if (!isPlainObject(patch)) return out;
  for (const [k, v] of Object.entries(patch)) {
    if (isPlainObject(v) && isPlainObject(out[k])) {
      out[k] = mergeDeep(out[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

async function saveConfigOverrides(nextConfigPayload) {
  const sanitized = sanitizeConfig(mergeDeep(DEFAULT_CONFIG, nextConfigPayload));
  const diff = diffConfig(sanitized, DEFAULT_CONFIG);
  await db.setSetting(CONFIG_KEY, JSON.stringify(diff));
  applyDeepInPlace(config, sanitized);
  return {
    configCurrent: JSON.parse(JSON.stringify(config)),
    configOverrides: diff,
  };
}

async function resetConfigOverrides() {
  await db.setSetting(CONFIG_KEY, '{}');
  applyDeepInPlace(config, DEFAULT_CONFIG);
  return {
    configCurrent: JSON.parse(JSON.stringify(config)),
    configOverrides: {},
  };
}

async function saveLocaleOverrides(lang, updates) {
  const code = i18n.normalizeLang(lang);
  if (!code) throw new Error(`Bahasa tidak dikenal: ${lang}`);
  if (!isPlainObject(updates)) throw new Error('Payload teks harus berupa object.');

  const baseDict = code === 'id' ? defaultId : defaultEn;
  const current = i18n.getLocaleOverrides(code);

  for (const [k, v] of Object.entries(updates)) {
    if (!(k in baseDict) && !(k in defaultEn)) continue; // ignore unknown keys
    if (v === null || v === undefined || String(v) === String(baseDict[k] ?? defaultEn[k] ?? '')) {
      delete current[k];
    } else {
      current[k] = String(v);
    }
  }

  await db.setSetting(LOCALE_KEY(code), JSON.stringify(current));
  i18n.setLocaleOverrides(code, current);
  return current;
}

async function resetLocaleOverrides(lang) {
  const targets = lang === 'all' ? ['id', 'en'] : [i18n.normalizeLang(lang)].filter(Boolean);
  if (!targets.length) throw new Error(`Bahasa tidak dikenal: ${lang}`);
  for (const code of targets) {
    await db.setSetting(LOCALE_KEY(code), '{}');
    i18n.setLocaleOverrides(code, {});
  }
  return {
    id: i18n.getLocaleOverrides('id'),
    en: i18n.getLocaleOverrides('en'),
  };
}

// Inspect src/commands/*.js metadata (names, descriptions, aliases, subcommands)
// so the /admin page can display every command accurately.
function listCommandMeta() {
  const cmdDir = path.join(__dirname, 'commands');
  const files = fs.readdirSync(cmdDir).filter((f) => f.endsWith('.js')).sort();
  return files.map((file) => {
    const mod = require(path.join(cmdDir, file));
    const json = typeof mod.data?.toJSON === 'function' ? mod.data.toJSON() : (mod.data || {});
    const subs = (json.options || [])
      .filter((o) => o.type === 1)
      .map((o) => ({ name: o.name, description: o.description || '' }));
    return {
      name: json.name || file.replace(/\.js$/, ''),
      description: json.description || '',
      aliases: Array.isArray(mod.aliases) ? mod.aliases : [],
      adminOnly: Boolean(json.default_member_permissions),
      subcommands: subs,
    };
  });
}

async function getAdminSnapshot() {
  await loadOverrides();
  return {
    configDefaults: DEFAULT_CONFIG,
    configCurrent: JSON.parse(JSON.stringify(config)),
    configOverrides: diffConfig(config, DEFAULT_CONFIG),
    localeDefaults: { id: defaultId, en: defaultEn },
    localeOverrides: {
      id: i18n.getLocaleOverrides('id'),
      en: i18n.getLocaleOverrides('en'),
    },
    commands: listCommandMeta(),
  };
}

module.exports = {
  DEFAULT_CONFIG,
  loadOverrides,
  saveConfigOverrides,
  resetConfigOverrides,
  saveLocaleOverrides,
  resetLocaleOverrides,
  getAdminSnapshot,
  listCommandMeta,
};
