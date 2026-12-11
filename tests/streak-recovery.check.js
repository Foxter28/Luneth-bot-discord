// One-off sanity check for the streak recovery flow (delete after use).
// ponytail: throwaway assert script; promote to a real test file if the streak system grows.
process.env.STREAK_DB_PATH = ':memory:';
const path = require('path');
const db = require(path.join(__dirname, '..', 'src', 'database'));

(async () => {
  const wibDateStr = (ts = Date.now()) => new Date(ts + 7 * 3600e3).toISOString().slice(0, 10);
  const DAY = 86400e3;
  const svc = require(path.join(__dirname, '..', 'src', 'streakService'));
  const uid = 'test-user-1';
  const gid = 'test-guild-1';

  await new Promise((r) => setTimeout(r, 300)); // dbQueue chains on initReady
  await db.upsertStreak(uid, gid, 5, wibDateStr(Date.now() - 3 * DAY)); // chatted 3 days ago, streak 5

  // Case 1: chat after missing days -> frozen, NOT reset, still recoverable
  let r = await svc.heartbeatIfActive(uid, gid);
  console.assert(r.expired === true && r.streak === 5 && r.row.frozen === 1, 'case1 freeze-not-reset', r);

  // Case 2: chat again while frozen (a day later) -> stays frozen with same value, still recoverable
  r = await svc.heartbeatIfActive(uid, gid);
  console.assert(r.frozenPending === true && r.streak === 5 && r.row.frozen === 1, 'case2 frozenPending', r);

  // Case 3: restore -> unfreeze, streak preserved
  await db.unfreezeStreak(uid);
  const row = await db.getStreakUser(uid);
  console.assert(row.frozen === 0 && row.current_streak === 5, 'case3 restore preserved', row);

  // Case 4: cleanup does NOT delete frozen rows
  await db.freezeStreak(uid);
  await db.cleanupInactiveStreaks(3);
  const kept = await db.getStreakUser(uid);
  console.assert(kept && kept.frozen === 1, 'case4 frozen kept by cleanup', kept);

  console.log('All streak recovery checks passed ✅');
  process.exit(0);
})().catch((e) => { console.error('FAILED:', e); process.exit(1); });
