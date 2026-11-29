// Opened in a normal tab from the panel's "Argus button on posts" switch.
// Chrome reliably shows its permission prompt from a tab; from a side panel it often does not.
import { X_ORIGINS } from './xorigins.ts';

const btn = document.getElementById('allow') as HTMLButtonElement;
const status = document.getElementById('status')!;
const say = (text: string, cls = '') => {
  status.textContent = text;
  status.className = `status ${cls}`;
};

async function finish() {
  btn.disabled = true;
  btn.textContent = 'The Argus button is on';
  say('Done. Go back to X: every post now has the Argus eye. This tab will close.', 'ok');
  await chrome.runtime.sendMessage({ type: 'sync-inpage' }).catch(() => {});
  setTimeout(() => window.close(), 2200);
}

// An unpacked extension serves new pages from disk at once, but keeps the manifest it
// was loaded with until it is reloaded. Without the optional x.com permission in the
// running manifest, Chrome refuses the request, so offer the reload first.
const stale = !(chrome.runtime.getManifest() as { optional_host_permissions?: string[] }).optional_host_permissions?.length;
function offerReload() {
  btn.textContent = 'Reload Argus to finish updating';
  btn.dataset.reload = '1';
  say('Argus was updated but is still running its previous setup. Reload it once (this tab will close), then turn the button on again from the panel.', 'err');
}
if (stale) offerReload();

btn.addEventListener('click', async () => {
  if (btn.dataset.reload) return chrome.runtime.reload();
  try {
    // Must be the first await inside the click so Chrome treats it as a user gesture.
    const granted = await chrome.permissions.request({ origins: X_ORIGINS });
    if (granted) return void (await finish());
    say('Access was not granted, so the button stays off. You can try again.', 'err');
  } catch (e) {
    const msg = (e as Error).message;
    if (/specified in the manifest/i.test(msg)) offerReload();
    else say(`The browser refused the request: ${msg}`, 'err');
  }
});

void chrome.permissions.contains({ origins: [X_ORIGINS[0]!] }).then((on) => { if (on) void finish(); });
