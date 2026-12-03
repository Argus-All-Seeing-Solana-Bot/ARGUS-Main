import { action, h, icon } from './hud-elements.ts';

export type Copy = (text: string, label: string) => Promise<boolean>;

const currency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumSignificantDigits: 4,
});
export const fullCurrency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 6,
});
export const holders = new Intl.NumberFormat('en-US');
const compactHolders = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 4 });
export const dollars = (value: number) => (value > 0 && value < 0.01 ? '<$0.01' : currency.format(value));
export const holderCount = (value: number) => (value < 1_000_000 ? holders : compactHolders).format(value);

export function age(iso: string): string {
  const elapsed = Date.now() - Date.parse(iso);
  if (!Number.isFinite(elapsed) || elapsed < 0) return '—';
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 60) return `${days}d`;
  if (days < 365) return `${Math.floor(days / 30)}mo`;
  return `${(days / 365.25).toFixed(1)}y`;
}

export function addressLine(address: string, copy: Copy, label = 'Contract address') {
  const button = action(`Copy ${label.toLowerCase()}`, 'copy', async () => {
    if (!(await copy(address, label))) return;
    button.replaceChildren(icon('check'));
    setTimeout(() => button.replaceChildren(icon('copy')), 1400);
  });
  return h(
    'div',
    { class: 'address-line' },
    h('span', { class: 'address-tag' }, label),
    h(
      'code',
      { title: address },
      h('span', { class: 'address-start' }, address.slice(0, -7)),
      h('span', { class: 'address-end' }, address.slice(-7)),
    ),
    button,
  );
}
