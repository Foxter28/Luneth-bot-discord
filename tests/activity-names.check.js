const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const https = require('node:https');

process.env.DISCORD_TOKEN = 'test-token';
const originalRequest = https.request;
let calls = 0;
https.request = (_opts, cb) => {
  calls++;
  const req = new EventEmitter();
  req.setTimeout = () => req;
  req.end = () => {
    const res = new EventEmitter();
    res.statusCode = 200;
    cb(res);
    process.nextTick(() => {
      res.emit('data', JSON.stringify({ id: '123', username: 'raw_name', global_name: 'Display Name' }));
      res.emit('end');
    });
  };
  return req;
};

const { fetchDiscordUser } = require('../src/discordService');

(async () => {
  const a = await fetchDiscordUser('123');
  const b = await fetchDiscordUser('123');
  assert.equal(a.username, 'Display Name');
  assert.equal(b, a);
  assert.equal(calls, 1, 'username lookups must be cached');
  https.request = originalRequest;
  console.log('✅ activity name resolution check passed');
})().catch((e) => {
  https.request = originalRequest;
  console.error(e);
  process.exit(1);
});
