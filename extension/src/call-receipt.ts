import { shortMint, statusIdFromUrl } from '../../shared/solana.ts';
import type { CallReceiptHistory, InlineToken } from '../../shared/types.ts';
import type { ReceiptTheme } from './call-receipt-art.ts';
import { receiptImage, receiptNotes, receiptSummary, receiptValues, type ReceiptShare } from './call-receipt-image.ts';
import { external, h, icon } from './hud-elements.ts';
import { inlinePostUrl } from './inline-evidence.ts';
import { chartDate } from './price-plot.ts';

interface ReceiptOptions {
  receipt: CallReceiptHistory;
  postedAt: number;
  token: InlineToken;
  postUrl: string | null;
  tokenLabel?: string;
}

function metric() {
  const label = h('dt');
  const value = h('dd');
  const node = h('div', {}, label, value);
  return {
    node,
    update(name: string, text: string, percent: number | null) {
      label.textContent = name;
      value.textContent = text;
      value.dataset.direction = percent == null || percent === 0 ? 'flat' : percent > 0 ? 'up' : 'down';
    },
  };
}

function downloadImage(blob: Blob, mint: string) {
  const url = URL.createObjectURL(blob);
  const link = h('a', { href: url, download: `argus-call-receipt-${mint.slice(0, 8)}.png` });
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

export function callReceiptView({ receipt, postedAt, token, postUrl, tokenLabel }: ReceiptOptions) {
  const postId = statusIdFromUrl(postUrl);
  const post = postUrl && postId ? inlinePostUrl(postUrl, 'https://x.com', postId) : null;
  const label = tokenLabel ?? (token.symbol ? `$${token.symbol}` : (token.name ?? shortMint(token.mint)));
  let share: ReceiptShare = { receipt, postedAt, mint: token.mint, post, label };
  let theme: ReceiptTheme = 'signal';
  let image: Promise<Blob> | undefined;
  const png = () => {
    if (!image) {
      const drawing = receiptImage(share, theme);
      image = drawing;
      void drawing.catch(() => {
        if (image === drawing) image = undefined;
      });
    }
    return image;
  };

  const before = metric();
  const after = metric();
  const context = h('p', { class: 'receipt-context' });
  const status = h('p', { class: 'receipt-status', role: 'status' });
  let latestOperation: symbol | undefined;
  const style = h(
    'select',
    { 'aria-label': 'Share card style' },
    h('option', { value: 'signal' }, 'Signal'),
    h('option', { value: 'sticker' }, 'Sticker'),
  );
  const copy = h('button', { type: 'button', class: 'receipt-copy' }, icon('copy'), 'Copy receipt');
  const download = h('button', { type: 'button', class: 'quiet' }, 'Download PNG');
  const node = h(
    'section',
    { class: 'call-receipt', 'aria-label': 'Call receipt' },
    h('h3', {}, 'Call receipt'),
    h('dl', { class: 'receipt-metrics' }, before.node, after.node),
    context,
    h(
      'div',
      { class: 'receipt-actions' },
      h('label', { class: 'receipt-style' }, 'Style', style),
      copy,
      download,
      post ? external(post, { class: 'quiet' }, 'View original post', icon('external')) : null,
    ),
    status,
  );

  function update(latest: CallReceiptHistory) {
    if (share.receipt !== latest) image = undefined;
    share = { ...share, receipt: latest };
    const values = receiptValues(latest, postedAt);
    before.update(values.beforeLabel, values.before, latest.beforePct);
    after.update(values.afterLabel, values.after, latest.afterPct);
    context.textContent = receiptNotes(latest, chartDate).join(' · ');
    context.title = latest.afterPct == null ? '' : 'Based on closed USD candles';
  }

  async function shareWith(button: HTMLButtonElement, run: () => Promise<void>, success: string, failure: string) {
    if (button.getAttribute('aria-disabled') === 'true') return;
    const operation = Symbol();
    latestOperation = operation;
    button.setAttribute('aria-disabled', 'true');
    status.textContent = '';
    try {
      await run();
      if (latestOperation === operation) status.textContent = success;
    } catch {
      if (latestOperation === operation) status.textContent = failure;
    } finally {
      button.removeAttribute('aria-disabled');
    }
  }

  style.addEventListener('change', () => {
    theme = style.value === 'sticker' ? 'sticker' : 'signal';
    image = undefined;
    latestOperation = undefined;
    status.textContent = '';
  });
  copy.addEventListener('click', () => {
    void shareWith(
      copy,
      () => {
        if (!navigator.clipboard?.write || typeof ClipboardItem !== 'function') {
          throw new Error('Clipboard unavailable');
        }
        return navigator.clipboard.write([
          new ClipboardItem({
            'image/png': png(),
            'text/plain': new Blob([receiptSummary(share)], { type: 'text/plain' }),
          }),
        ]);
      },
      'Receipt copied.',
      'Clipboard unavailable. Download the PNG to share it.',
    );
  });
  download.addEventListener('click', () => {
    void shareWith(
      download,
      async () => downloadImage(await png(), token.mint),
      'Receipt downloaded.',
      'Could not download the receipt.',
    );
  });
  update(receipt);
  return { node, update };
}
