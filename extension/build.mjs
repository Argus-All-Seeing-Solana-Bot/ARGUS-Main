// Builds the unpacked extension into dist/extension (or dist/extension-test with --test).
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const test = process.argv.includes('--test');
if (existsSync(join(root, '.env')) && !process.env.ARGUS_SKIP_DOTENV) process.loadEnvFile(join(root, '.env'));
const api = (process.env.ARGUS_API_ORIGIN || 'http://127.0.0.1:8787').replace(/\/$/, '');
const out = join(root, 'dist', test ? 'extension-test' : 'extension');

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'icons'), { recursive: true });

await build({
  entryPoints: { background: join(here, 'src/background.ts'), sidepanel: join(here, 'src/sidepanel.ts'), inpage: join(here, 'src/inpage.ts'), enable: join(here, 'src/enable.ts') },
  outdir: out,
  bundle: true,
  format: 'esm',
  target: 'chrome120',
  minifySyntax: true,
  sourcemap: false,
  legalComments: 'none',
  define: { __ARGUS_API__: JSON.stringify(api), __ARGUS_TEST__: String(test) },
});

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const manifest = {
  manifest_version: 3,
  name: test ? 'Argus (test build)' : 'Argus',
  version: pkg.version,
  description: 'Identify the Solana memecoin an X post refers to, with the evidence for each match.',
  minimum_chrome_version: '116',
  action: { default_title: 'Argus: look up this post', default_icon: { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png' } },
  icons: { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png', 48: 'icons/icon-48.png', 128: 'icons/icon-128.png' },
  side_panel: { default_path: 'sidepanel.html' },
  background: { service_worker: 'background.js', type: 'module' },
  // activeTab + scripting: read the post only after the user clicks. No content scripts, no x.com host permission.
  permissions: ['activeTab', 'scripting', 'sidePanel', 'contextMenus', 'storage'],
  host_permissions: [`${api}/*`],
  // Only requested when the user turns on the in-page Argus button in the panel.
  optional_host_permissions: ['https://x.com/*', 'https://twitter.com/*'],
  commands: { _execute_action: { suggested_key: { default: 'Alt+Shift+A', mac: 'Alt+Shift+A' }, description: 'Check the open post with Argus' } },
  content_security_policy: { extension_pages: `script-src 'self'; object-src 'self'; connect-src ${api}; img-src 'self' data:` },
};
if (test) {
  // Automation cannot click the toolbar, so the test build gets the x.com access a click would grant.
  manifest.host_permissions.push('https://x.com/*', 'https://twitter.com/*');
  delete manifest.optional_host_permissions;
}
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
for (const f of ['sidepanel.html', 'sidepanel.css', 'enable.html']) copyFileSync(join(here, 'static', f), join(out, f));
// Brand mark: extension/static/logo.png if the team supplies the original artwork, else the SVG redraw.
const png = join(here, 'static/logo.png');
const src = existsSync(png) ? { input: readFileSync(png), opts: {} } : { input: readFileSync(join(here, 'static/icon.svg')), opts: { density: 300 } };
const mark = (size) => sharp(src.input, src.opts).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png();
for (const s of [16, 32, 48, 128]) await mark(s).toFile(join(out, 'icons', `icon-${s}.png`));
await mark(192).toFile(join(out, 'icons', 'logo.png'));
console.log(`Built ${test ? 'test ' : ''}extension -> ${out} (API ${api})`);
