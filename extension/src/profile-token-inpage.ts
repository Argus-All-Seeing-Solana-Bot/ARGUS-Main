import {
  profileHandleFromUrl,
  type ProfileTokensRequest,
  type ProfileTokensResult,
} from '../../shared/profile-tokens.ts';
import type { HolderProfile, InlineHistory, KolTokenActivity } from '../../shared/types.ts';
import { boundedText, createTokenReferences } from './token-evidence.ts';

const CONTROL = 'data-argus-profile-tokens-control';
const PANEL = 'data-argus-profile-tokens';
const NAME = '[data-testid="UserName"]';
const BIO = '[data-testid="UserDescription"], [data-testid="UserBio"]';
const WEBSITE = '[data-testid="UserUrl"]';
const DETAILS = `${BIO}, ${WEBSITE}, [data-testid="UserProfileHeader_Items"], [data-testid="userActions"], [data-testid="editProfileButton"]`;
const TABS = 'a[role="tab"][href], [role="tablist"] a[href]';
const FEED = 'section, [role="feed"], [aria-label^="Timeline:"], [data-testid="cellInnerDiv"], article';
const HIDDEN = '[hidden], [aria-hidden="true"]';

const CONTROL_STYLE = `
  :host { display: block; padding: 5px 16px 8px; }
  button {
    display: inline-flex; align-items: center; gap: 6px; min-height: 34px; padding: 5px 12px;
    border: 1px solid #6f5495; border-radius: 999px; background: #1b1426; color: #f1e7ff;
    font: 600 13px/1.2 "Argus Chakra", system-ui, sans-serif; cursor: pointer;
  }
  button:hover, button[aria-expanded="true"] { border-color: #b383f3; background: #2b1c3e; }
  button:focus-visible { outline: 2px solid #b383f3; outline-offset: 2px; }
  svg { width: 18px; height: 18px; flex: none; }
`;

type ActivityType = 'argus-profile-history' | 'argus-profile-holders' | 'argus-profile-kols';
export type ProfileTokenMessage =
  | { type: 'argus-profile-tokens'; request: ProfileTokensRequest }
  | { type: ActivityType; handle: string; mint: string };

export interface ProfileTokenViewOptions {
  handle: string;
  load: () => Promise<ProfileTokensResult | null>;
  loadHistory: (mint: string) => Promise<Pick<InlineHistory, 'points'> | null>;
  loadHolders: (mint: string) => Promise<HolderProfile | null>;
  loadKols: (mint: string) => Promise<KolTokenActivity | null>;
}

interface ProfileView {
  node: HTMLElement;
  dispose(): void;
}

interface Dependencies {
  makeMark: () => SVGSVGElement;
  makeView: (options: ProfileTokenViewOptions) => ProfileView;
  send: (message: ProfileTokenMessage) => Promise<unknown>;
  shadowMode: ShadowRootMode;
}

function isOwned(node: Element) {
  return !node.closest(`article, [role="feed"], [data-testid="cellInnerDiv"], [data-testid="UserCell"], ${HIDDEN}`);
}

function nameHandle(node: Element) {
  const spans = [...node.querySelectorAll('span')].reverse();
  for (const label of [...spans, node]) {
    if (!isOwned(label)) continue;
    const handle = label.textContent?.trim().match(/^@([A-Za-z0-9_]{1,15})$/)?.[1];
    if (handle) return handle;
  }
  return null;
}

function isAfter(earlier: Element, later: Element) {
  return !!(earlier.compareDocumentPosition(later) & earlier.DOCUMENT_POSITION_FOLLOWING);
}

function profileBoundary(primary: Element, name: Element, handle: string) {
  for (const marker of primary.querySelectorAll(`${TABS}, ${FEED}`)) {
    if (!isAfter(name, marker) || marker.closest(HIDDEN)) continue;
    if (marker.matches(FEED)) return marker;
    if (!isOwned(marker) || profileHandleFromUrl((marker as HTMLAnchorElement).href)?.toLowerCase() !== handle)
      continue;
    const tabs = marker.closest('[role="tablist"], [role="navigation"], nav') ?? marker.parentElement;
    if (tabs && isAfter(name, tabs)) return tabs;
  }
  return null;
}

function profileLayout(doc: Document) {
  const route = profileHandleFromUrl(doc.URL)?.toLowerCase();
  if (!route) return null;
  const primary = doc.querySelector('[data-testid="primaryColumn"]');
  if (!primary) return null;
  const name = [...primary.querySelectorAll(NAME)].find(isOwned);
  const handle = name && nameHandle(name);
  if (!name || !handle || handle.toLowerCase() !== route) return null;

  const boundary = profileBoundary(primary, name, route);
  const details = [...primary.querySelectorAll(DETAILS)].filter(
    (node) => isOwned(node) && isAfter(name, node) && (!boundary || isAfter(node, boundary)),
  );
  const end = details.at(-1) ?? name;
  let branch = boundary ?? end;
  while (branch.parentElement && branch.parentElement !== primary && (!boundary || !branch.parentElement.contains(end)))
    branch = branch.parentElement;
  let before = boundary ? branch : branch.nextElementSibling;
  while (before?.matches(`[${CONTROL}], [${PANEL}]`)) before = before.nextElementSibling;
  return {
    name,
    handle,
    route,
    parent: branch.parentElement!,
    before,
    bio: details.find((node) => node.matches(BIO)),
    website: details.find((node) => node.matches(WEBSITE)),
  };
}

function referencesFor({ bio, website }: NonNullable<ReturnType<typeof profileLayout>>) {
  const references = createTokenReferences();
  if (bio) {
    references.readText(boundedText(bio, isOwned));
    for (const anchor of bio.querySelectorAll('a[href]')) {
      if (isOwned(anchor)) references.readLink(anchor);
    }
  }
  if (website) {
    const link = website.matches('a[href]') ? website : website.querySelector('a[href]');
    if (link && isOwned(link)) references.readLink(link);
  }
  return references.list();
}

function keepProfileEventsWithin(root: ShadowRoot) {
  const stop = (event: Event) => event.stopPropagation();
  for (const type of ['pointerdown', 'mousedown', 'click']) root.addEventListener(type, stop);
  root.addEventListener('keydown', (event) => {
    if ('key' in event && (event.key === 'Enter' || event.key === ' ')) event.stopPropagation();
  });
}

interface ActiveProfile {
  name: Element;
  route: string;
  control: HTMLElement;
  button: HTMLButtonElement;
  panel?: { host: HTMLElement; view?: ProfileView };
}

export function createProfileTokenInpage(doc: Document, { makeMark, makeView, send, shadowMode }: Dependencies) {
  doc.querySelectorAll(`[${CONTROL}], [${PANEL}]`).forEach((host) => host.remove());
  let active: ActiveProfile | undefined;

  function close(profile: ActiveProfile) {
    profile.panel?.view?.dispose();
    profile.panel?.host.remove();
    delete profile.panel;
    profile.button.setAttribute('aria-expanded', 'false');
  }

  function clear() {
    if (!active) return;
    close(active);
    active.control.remove();
    active = undefined;
  }

  function open(profile: ActiveProfile) {
    const layout = profileLayout(doc);
    if (!layout || layout.name !== profile.name || active !== profile || !profile.control.isConnected) return;
    const host = doc.createElement('div');
    host.setAttribute(PANEL, layout.route);
    host.style.cssText = 'display:block; min-width:0; padding:0 16px';
    const shadow = host.attachShadow({ mode: shadowMode });
    keepProfileEventsWithin(shadow);
    profile.control.after(host);
    const panel: NonNullable<ActiveProfile['panel']> = { host };
    profile.panel = panel;
    profile.button.setAttribute('aria-expanded', 'true');

    const current = () =>
      profile.panel === panel &&
      host.isConnected &&
      profile.name.isConnected &&
      isOwned(profile.name) &&
      nameHandle(profile.name)?.toLowerCase() === layout.route &&
      profileHandleFromUrl(doc.URL)?.toLowerCase() === layout.route;
    async function request<T>(message: ProfileTokenMessage): Promise<T | null> {
      if (!current()) return null;
      try {
        const result = await send(message);
        return current() ? ((result ?? null) as T | null) : null;
      } catch {
        return null;
      }
    }
    const activity = <T>(type: ActivityType, mint: string) => request<T>({ type, mint, handle: layout.route });
    panel.view = makeView({
      handle: layout.handle,
      load: () => {
        const latest = profileLayout(doc);
        return latest?.name === profile.name
          ? request({
              type: 'argus-profile-tokens',
              request: { handle: layout.route, references: referencesFor(latest) },
            })
          : Promise.resolve(null);
      },
      loadHistory: (mint) => activity('argus-profile-history', mint),
      loadHolders: (mint) => activity('argus-profile-holders', mint),
      loadKols: (mint) => activity('argus-profile-kols', mint),
    });
    shadow.append(panel.view.node);
  }

  function createControl(name: Element, route: string): ActiveProfile {
    const control = doc.createElement('div');
    control.setAttribute(CONTROL, route);
    const shadow = control.attachShadow({ mode: shadowMode });
    keepProfileEventsWithin(shadow);
    const style = doc.createElement('style');
    style.textContent = CONTROL_STYLE;
    const button = doc.createElement('button');
    button.type = 'button';
    button.setAttribute('data-argus-profile-tokens-action', '');
    button.setAttribute('aria-label', 'Check profile tokens with Argus');
    button.setAttribute('aria-expanded', 'false');
    button.append('Check profile tokens', makeMark());
    shadow.append(style, button);
    const profile: ActiveProfile = { name, route, control, button };
    button.addEventListener('click', () => (profile.panel ? close(profile) : open(profile)));
    return profile;
  }

  return {
    clear,
    sync() {
      const layout = profileLayout(doc);
      if (active && (!layout || active.route !== layout.route || active.name !== layout.name)) clear();
      if (!layout) return;
      active ??= createControl(layout.name, layout.route);
      const { control, panel } = active;
      const end = panel?.host ?? control;
      if (
        control.parentElement === layout.parent &&
        (!panel || control.nextElementSibling === panel.host) &&
        end.nextElementSibling === layout.before
      )
        return;
      layout.parent.insertBefore(control, layout.before);
      if (panel) control.after(panel.host);
    },
  };
}
