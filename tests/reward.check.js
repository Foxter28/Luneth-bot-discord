// One-off sanity check for the claim reward flow (no framework).
// ponytail: throwaway assert script; promote to a real test file if rewards grow.
process.env.STREAK_DB_PATH = ':memory:';
const assert = require('assert');
const db = require('../src/database');
const MINUTE_MS = 60 * 1000;

(async () => {
  await new Promise((r) => setTimeout(r, 300)); // dbQueue chains on initReady

  const now = Date.now();
  const r = await db.createReward('guild-1', 'chan-1', 5000, 'Selamat!', now + 30 * MINUTE_MS, 'admin-1');
  assert(r && r.id > 0 && r.amount === 5000, 'reward created', r);
  assert.strictEqual(r.cancelled, 0, 'not cancelled on create');
  assert.strictEqual((await db.getReward(r.id)).note, 'Selamat!');

  // First claim succeeds, second is rejected (PK enforces it).
  assert.strictEqual(await db.claimReward(r.id, 'user-1'), true, 'first claim');
  assert.strictEqual(await db.claimReward(r.id, 'user-1'), false, 'double claim blocked');
  assert.strictEqual(await db.claimReward(r.id, 'user-2'), true, 'other user can claim');

  // A claimant who never /start-ed is auto-registered; balance is credited.
  const first = await db.getOrCreateUser('user-1');
  assert.strictEqual(first.isNew, true, 'new claimant is marked new for role grant');
  assert.strictEqual((await db.getOrCreateUser('user-1')).isNew, false, 'not new on second call');
  const before = (await db.getUser('user-1')).balance;
  await db.updateBalance('user-1', r.amount);
  assert.strictEqual((await db.getUser('user-1')).balance, before + r.amount, 'balance credited');

  // Cancel: reward disappears from the active picker; getReward still finds it.
  const listBefore = await db.listActiveRewards();
  assert(listBefore.some((x) => x.id === r.id), 'reward listed as active');
  await db.cancelReward(r.id);
  assert.strictEqual((await db.getReward(r.id)).cancelled, 1, 'cancelled flag set');
  assert(!(await db.listActiveRewards()).some((x) => x.id === r.id), 'cancelled reward hidden from picker');

  // Route guard: handleComponent ignores unrelated interactions.
  const rewardCmd = require('../src/commands/reward');
  assert.strictEqual(await rewardCmd.handleComponent({ isButton: () => false, customId: 'x' }), false);
  assert.strictEqual(await rewardCmd.handleComponent({ isButton: () => true, customId: 'other' }), false);

  console.log('All reward checks passed ✅');
  process.exit(0);
})().catch((e) => { console.error('FAILED:', e); process.exit(1); });
