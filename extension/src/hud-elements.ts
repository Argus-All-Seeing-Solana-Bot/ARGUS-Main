export type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  for (const child of children) if (child != null && child !== false) element.append(child);
  return element;
}

const icons = {
  check: '<path d="m5 12 4.5 4.5 9.5-9.5"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  clock: '<circle cx="12" cy="12" r="8.25"/><path d="M12 7.75V12l3 2"/>',
  cloud:
    '<path d="M4.5 4.5l15 15m-2.75-2.5H7a3.75 3.75 0 0 1-1.1-7.33m3.66-3.35a5.25 5.25 0 0 1 7.15 3.93h.45a3.35 3.35 0 0 1 2.46 5.63"/>',
  copy: '<rect x="8.25" y="8.25" width="11.5" height="11.5" rx="1.45"/><path d="M15.75 5.75v-.25A1.25 1.25 0 0 0 14.5 4.25h-9A1.25 1.25 0 0 0 4.25 5.5v9a1.25 1.25 0 0 0 1.25 1.25h.25"/>',
  evidence: '<path d="M6 3.75h8.5L18 7.25v13H6zM14.5 3.75v3.5H18M9 11h6m-6 3h6m-6 3h3.5"/>',
  external: '<path d="M13 4.75h6.25V11m-.25-6L10.5 13.5m7.5.25v5.5H4.75V6h5.5"/>',
  eye: '<path d="M2.75 12s3.55-5.75 9.25-5.75S21.25 12 21.25 12s-3.55 5.75-9.25 5.75S2.75 12 2.75 12Z"/><circle cx="12" cy="12" r="2.5"/>',
  keyboard:
    '<rect x="3.75" y="6.5" width="16.5" height="11" rx="1.5"/><path d="M7 10h.01M10.3 10h.01m3.38 0h.01M17 10h.01M7 13.75h.01m2.99 0h4m2.99 0H17"/>',
  refresh: '<path d="M19.25 10.25a7.5 7.5 0 1 0-1.1 6.7M19.25 4.75v5.5h-5.5"/>',
  scan: '<path d="M8.5 4.25H4.25V8.5m11.25-4.25h4.25V8.5m0 7v4.25H15.5m-7 0H4.25V15.5M7.25 12S9.25 9 12 9s4.75 3 4.75 3-2 3-4.75 3-4.75-3-4.75-3Z"/><circle cx="12" cy="12" r=".9"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.25"/><path d="m15 15 4.75 4.75"/>',
  server:
    '<rect x="4" y="5" width="16" height="5.5" rx="1.25"/><rect x="4" y="13.5" width="16" height="5.5" rx="1.25"/><path d="M7.5 7.75h.01m-.01 8.5h.01m4.24-8.5h4.75m-4.75 8.5h4.75"/>',
  settings:
    '<path d="M4.25 6.75h4.5m3.5 0h7.5M4.25 12h10m3.5 0h2M4.25 17.25h2.5m3.5 0h9.5"/><circle cx="10.5" cy="6.75" r="1.75"/><circle cx="16" cy="12" r="1.75"/><circle cx="8.5" cy="17.25" r="1.75"/>',
  shield: '<path d="m12 3.75 7 2.75v4.75c0 3.9-2.75 6.85-7 9-4.25-2.15-7-5.1-7-9V6.5zM9 11.75l2 2 4-4"/>',
  trade: '<path d="M6 18 18 6m-8 0h8v8"/>',
  warn: '<path d="M12 4 3.5 19h17L12 4Zm0 6v3.4"/><circle cx="12" cy="16" r=".85" fill="currentColor" stroke="none"/>',
} as const;
export type IconName = keyof typeof icons;

export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.65');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.innerHTML = icons[name];
  return svg;
}

export function action(label: string, glyph: IconName, run: () => void, className = 'icon-button') {
  const button = h('button', { type: 'button', class: className, title: label, 'aria-label': label }, icon(glyph));
  button.addEventListener('click', run);
  return button;
}

export function safeHttps(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function external(href: string, attrs: Record<string, string>, ...children: Child[]) {
  return h('a', { ...attrs, href, target: '_blank', rel: 'noopener noreferrer' }, ...children);
}

export function disclosure(title: string, ...children: Child[]) {
  return h(
    'details',
    { class: 'disclosure' },
    h('summary', {}, title, icon('chevron')),
    h('div', { class: 'disclosure-body' }, ...children),
  );
}
