/**
 * Minimal per-user i18n: t(userId, key, params).
 * Master dictionary = en.json; other locales fall back to English per key.
 * ponytail: no pluralization engine — use {n} params ("day(s)") until a locale truly needs it.
 */
const db = require('./database');
const en = require('./locales/en.json');
const id = require('./locales/id.json');

const LOCALES = { en, id };
const OVERRIDES = { en: {}, id: {} }; // runtime admin overrides loaded from DB
const cache = new Map(); // userId -> lang, loaded lazily

const LANG_LABELS = { en: '🇬🇧 English', id: '🇮🇩 Bahasa Indonesia' };

const LANG_ALIASES = {
  id: 'id',
  ind: 'id',
  indo: 'id',
  indonesia: 'id',
  indonesian: 'id',
  bahasa: 'id',
  'bahasa indonesia': 'id',
  ina: 'id',
  en: 'en',
  eng: 'en',
  english: 'en',
  inggris: 'en',
  'bahasa inggris': 'en',
  'en-us': 'en',
  'en-gb': 'en',
};

function normalizeLang(raw) {
  if (!raw) return null;
  const key = String(raw).trim().toLowerCase().replace(/[_]+/g, ' ');
  return LANG_ALIASES[key] || null;
}

function getLang(userId) {
  return normalizeLang(cache.get(userId)) || 'en';
}

function resolve(lang, key, params) {
  const code = normalizeLang(lang) || 'en';
  let str = OVERRIDES[code]?.[key] ?? LOCALES[code]?.[key] ?? OVERRIDES.en?.[key] ?? en[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) str = str.replaceAll(`{${k}}`, String(v));
  }
  return str;
}

/** Replace in-memory locale overrides for a language ('en' | 'id'). */
function setLocaleOverrides(lang, map) {
  const code = normalizeLang(lang);
  if (!code) return;
  OVERRIDES[code] = map && typeof map === 'object' ? { ...map } : {};
}

function getLocaleOverrides(lang) {
  const code = normalizeLang(lang);
  return code ? { ...OVERRIDES[code] } : {};
}

/** Sync translate using the cached lang (safe before loadUserLang). */
function tSync(userId, key, params) {
  return resolve(getLang(userId), key, params);
}

/** Async translate: ensures the user's lang is loaded, then translates. */
async function t(userId, key, params) {
  await ensureUserLang(userId);
  return resolve(getLang(userId), key, params);
}

/** Preload/cache a user's language so synchronous tSync calls work. */
async function ensureUserLang(userId) {
  if (!userId) return 'en';
  if (!cache.has(userId)) {
    const raw = await db.getUserLang(userId).catch(() => 'en');
    cache.set(userId, normalizeLang(raw) || 'en');
  }
  return cache.get(userId);
}

/** Number formatting per locale (1,000 vs 1.000). */
function fmtNum(userId, n) {
  return Number(n).toLocaleString(getLang(userId) === 'id' ? 'id-ID' : 'en-US');
}

async function setUserLang(userId, lang) {
  const norm = normalizeLang(lang);
  if (!norm) throw new Error(`Invalid language: ${lang}`);
  await db.setUserLang(userId, norm);
  cache.set(userId, norm);
  return norm;
}

module.exports = { t, tSync, fmtNum, setUserLang, ensureUserLang, normalizeLang, getLang, LANG_LABELS, setLocaleOverrides, getLocaleOverrides };
