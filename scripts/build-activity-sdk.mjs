// Bundles @discord/embedded-app-sdk into ONE self-contained ES module.
// Discord's *.discordsays.com proxy only maps the exact URLs you registered, so
// a multi-file import tree (hundreds of relative .mjs requests) 404s there.
// Output: public/activity/sdk.js — served same-origin and stable across redeploys.
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

await build({
  stdin: { contents: "export { DiscordSDK } from '@discord/embedded-app-sdk';", resolveDir: root, loader: 'js' },
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2020',
  outfile: path.join(root, 'public', 'activity', 'sdk.js'),
  legalComments: 'none',
});
console.log('✅ public/activity/sdk.js built');
