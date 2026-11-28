require('dotenv').config();
const TOKEN = process.env.DISCORD_TOKEN;
const APP_ID = '1347890424919887892';

(async () => {
  const r = await fetch(`https://discord.com/api/v10/applications/${APP_ID}/rpc`, {
    headers: { Authorization: 'Bot ' + TOKEN },
  });
  const j = await r.json();
  console.log('embedded_surfaces:', JSON.stringify(j.embedded_surfaces));
  console.log('flags:', j.flags, '→', j.flags?.toString(2), '(binary)');
  console.log('IS_EMBEDDED flag (bit 17 / 131072):', !!(j.flags & 131072));
  console.log('embedded_activity_config:', JSON.stringify(j.embedded_activity_config, null, 2));

  // Check invite that was most recently created
  const guilds = await (await fetch('https://discord.com/api/v10/users/@me/guilds', {
    headers: { Authorization: 'Bot ' + TOKEN },
  })).json();
  console.log('\nBot guilds:', guilds.map(g => `${g.name} (${g.id})`));
})().catch(e => { console.error(e); process.exit(1); });
