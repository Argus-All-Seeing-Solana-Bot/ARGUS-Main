import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import sharp from 'sharp';
import { X_ORIGINS } from './src/xorigins.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const dist = join(root, 'dist');
const [mode, ...rest] = process.argv.slice(2);
if (rest.length || (mode !== undefined && mode !== '--test' && mode !== '--web-store')) {
  throw new Error('Usage: node extension/build.mjs [--test | --web-store]');
}
const test = mode === '--test';
const store = mode === '--web-store';
const hostedApi = 'https://argus-api.argus-launch-watcher.workers.dev';
const localApi = 'http://127.0.0.1:8787';

function apiOrigin(configured) {
  const value = configured?.trim() || (store ? '' : test ? localApi : hostedApi);
  if (!value) throw new Error('Set ARGUS_API_ORIGIN to your deployed HTTPS API origin for a Web Store build.');
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || !/^https?:\/\/[^/?#\\]+\/?$/i.test(value) || url.username || url.password) {
    throw new Error('ARGUS_API_ORIGIN must be an HTTP(S) origin with no path, query, fragment, or credentials.');
  }
  const host = url.hostname.replace(/\.$/, '');
  const ip = isIP(host.replace(/^\[|\]$/g, ''));
  if (!ip && !/^[a-z0-9.-]+$/.test(host)) throw new Error('ARGUS_API_ORIGIN must name a single API host.');
  if (store && (url.protocol !== 'https:' || ip || !host.includes('.') || /\.(localhost|local)$/.test(host))) {
    throw new Error('Web Store builds need a deployed HTTPS API hostname.');
  }
  if (X_ORIGINS.some((pattern) => new URL(pattern).hostname === host)) {
    throw new Error('ARGUS_API_ORIGIN must be separate from X.');
  }
  return url.origin;
}

function readVersion() {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (
    typeof version !== 'string' ||
    !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){0,3}$/.test(version) ||
    !version.split('.').some(Number) ||
    version.split('.').some((part) => Number(part) > 65535)
  ) {
    throw new Error('package.json must contain a valid Chrome extension version.');
  }
  return version;
}

const env = join(root, '.env');
if (!store && existsSync(env) && !process.env.ARGUS_SKIP_DOTENV) process.loadEnvFile(env);
const api = apiOrigin(process.env.ARGUS_API_ORIGIN);
const apiHost = new URL(api).hostname;
const loopback = apiHost === 'localhost' || apiHost === '[::1]' || (isIP(apiHost) === 4 && apiHost.startsWith('127.'));
const hosted = !test && !loopback;
const version = readVersion();
const out = join(dist, test ? 'extension-test' : store ? 'extension-web-store' : 'extension');
const minChrome = '116';
const pages = ['sidepanel.html', 'sidepanel.css', 'enable.html'];
const tradeMarks = ['axiom.png', 'gmgn.png', 'pumpfun.png', 'jupiter.png'].map((name) => `brands/${name}`);
const brandMarks = [...tradeMarks, 'brands/solscan.png', 'brands/telegram.png', 'brands/x.png'];
const fonts = [
  'fonts/chakra-petch-400.woff2',
  'fonts/chakra-petch-500.woff2',
  'fonts/chakra-petch-600.woff2',
  'fonts/chakra-petch-700.woff2',
  'fonts/share-tech-mono-400.woff2',
];
const staticFiles = [...pages, ...brandMarks, ...fonts, 'fonts/chakra-petch-OFL.txt', 'fonts/share-tech-mono-OFL.txt'];
const iconSizes = [16, 32, 48, 128];
const iconFiles = iconSizes.map((size) => `icons/icon-${size}.png`);
const entries = ['background', 'sidepanel', 'inpage', 'enable'];
const manifest = {
  manifest_version: 3,
  name: test ? 'Argus (test build)' : 'Argus',
  version,
  description:
    'Identify Solana memecoins referenced on X and see the evidence, price history, and wallet activity for each match.',
  minimum_chrome_version: minChrome,
  action: {
    default_title: 'Argus: look up this post',
    default_icon: { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png' },
  },
  icons: Object.fromEntries(iconSizes.map((size, index) => [size, iconFiles[index]])),
  side_panel: { default_path: 'sidepanel.html' },
  background: { service_worker: 'background.js', type: 'module' },
  permissions: ['activeTab', 'scripting', 'sidePanel', 'contextMenus', 'storage'],
  host_permissions: [`${api}/*`, ...(test ? X_ORIGINS : [])],
  ...(test ? {} : { optional_host_permissions: X_ORIGINS }),
  web_accessible_resources: [
    { resources: tradeMarks, matches: X_ORIGINS },
    { resources: fonts, matches: X_ORIGINS },
  ],
  commands: {
    _execute_action: {
      suggested_key: { default: 'Alt+Shift+A', mac: 'Alt+Shift+A' },
      description: 'Check the open post with Argus',
    },
  },
  content_security_policy: {
    extension_pages: `script-src 'self'; object-src 'self'; connect-src ${api}; img-src 'self' data:`,
  },
};

function writeStoreZip(directory, zipPath) {
  const files = [
    'manifest.json',
    ...entries.map((name) => `${name}.js`),
    ...staticFiles,
    ...iconFiles,
    'icons/logo.png',
  ];
  const zipEnv = { ...process.env };
  for (const key of ['ZIPOPT', 'UNZIP', 'UNZIPOPT', 'ZIPINFO', 'ZIPINFOOPT']) delete zipEnv[key];
  execFileSync('zip', ['-q', '-X', zipPath, ...files], { cwd: directory, env: zipEnv });
  execFileSync('unzip', ['-tqq', zipPath], { env: zipEnv });
  const archived = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8', env: zipEnv }).trim().split('\n');
  if (archived.length !== files.length || files.some((file) => !archived.includes(file))) {
    throw new Error('Web Store archive contains an unexpected set of files.');
  }
}

mkdirSync(dist, { recursive: true });
const staging = mkdtempSync(join(dist, '.extension-'));
const directory = join(staging, 'package');
try {
  await build({
    entryPoints: Object.fromEntries(entries.map((name) => [name, join(here, `src/${name}.ts`)])),
    outdir: directory,
    bundle: true,
    format: 'esm',
    target: `chrome${minChrome}`,
    minifySyntax: true,
    sourcemap: false,
    legalComments: 'none',
    loader: { '.svg': 'text' },
    define: { __ARGUS_API__: JSON.stringify(api), __ARGUS_TEST__: String(test), __ARGUS_HOSTED__: String(hosted) },
  });
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const file of staticFiles) {
    const destination = join(directory, file);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(here, 'static', file), destination);
  }

  mkdirSync(join(directory, 'icons'), { recursive: true });
  const logo = join(here, 'static/logo.png');
  const source = existsSync(logo) ? sharp(logo) : sharp(join(here, 'static/argus-mark.svg'), { density: 300 });
  await Promise.all(
    [...iconSizes, 192].map((size) =>
      source
        .clone()
        .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png()
        .toFile(join(directory, 'icons', size === 192 ? 'logo.png' : `icon-${size}.png`)),
    ),
  );

  const archive = `argus-${version}-web-store.zip`;
  const stagedArchive = join(staging, archive);
  if (store) writeStoreZip(directory, stagedArchive);
  rmSync(out, { recursive: true, force: true });
  renameSync(directory, out);
  if (store) {
    const zip = join(dist, archive);
    renameSync(stagedArchive, zip);
    console.log(`Built Web Store ZIP -> ${zip} (API ${api})`);
  } else console.log(`Built ${test ? 'test ' : ''}extension -> ${out} (API ${api})`);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
