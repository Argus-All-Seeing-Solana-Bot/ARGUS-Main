import { lookupAccessGranted } from './lookup-access.ts';
import { grantedXOrigins, X_ORIGINS } from './xorigins.ts';

const btn = document.getElementById('allow') as HTMLButtonElement;
const status = document.getElementById('status')!;
let complete = false;
const say = (text: string, cls = '') => {
  status.textContent = text;
  status.className = `status ${cls}`;
};

async function finish() {
  const result = (await chrome.runtime.sendMessage({ type: 'sync-inpage' })) as { ok?: boolean } | undefined;
  if (!result?.ok) throw new Error('Argus could not add buttons to X. Try again.');
  complete = true;
  btn.textContent = 'Argus buttons are on';
  say('Go back to X to check posts and profiles. This tab will close.', 'ok');
  setTimeout(() => window.close(), 2200);
}

// An unpacked extension serves new pages from disk at once, but keeps the manifest it
// was loaded with until it is reloaded. Without the optional x.com permission in the
// running manifest, Chrome refuses the request, so offer the reload first.
const stale = !(chrome.runtime.getManifest() as { optional_host_permissions?: string[] }).optional_host_permissions
  ?.length;
function offerReload() {
  btn.textContent = 'Reload Argus to finish updating';
  btn.dataset.reload = '1';
  say(
    'Argus was updated but is still running its previous setup. Reload it once (this tab will close), then turn the button on again from the panel.',
    'err',
  );
}
async function enable(requestPermission: boolean) {
  if (btn.disabled) return;
  if (btn.dataset.reload) return chrome.runtime.reload();
  btn.disabled = true;
  try {
    if (requestPermission && !(await chrome.permissions.request({ origins: X_ORIGINS }))) {
      say('Access was not granted. You can try again.', 'err');
      return;
    }
    await finish();
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Argus could not add buttons to X. Try again.';
    if (/specified in the manifest/i.test(msg)) offerReload();
    else say(msg, 'err');
  } finally {
    btn.disabled = complete;
  }
}

btn.addEventListener('click', () => void enable(true));
btn.disabled = true;
void lookupAccessGranted()
  .then(async (granted) => {
    if (!granted) {
      say('Enable lookups in the Argus side panel first.', 'err');
      return;
    }
    btn.disabled = false;
    if (stale) return offerReload();
    const origins = await grantedXOrigins((query) => chrome.permissions.contains(query));
    if (origins.length === X_ORIGINS.length) void enable(false);
  })
  .catch(() => say('Could not check Argus access.', 'err'));
