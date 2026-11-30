const fs = require('fs');
const s = fs.readFileSync(__dirname + '/../public/activity/index.html', 'utf8');
const ids = new Set([...s.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
const refs = [...s.matchAll(/\$\('([^']+)'\)/g)].map(m => m[1]);
const missing = [...new Set(refs.filter(r => !ids.has(r)))];
console.log('MISSING IDS:', missing.join(', ') || 'none');
