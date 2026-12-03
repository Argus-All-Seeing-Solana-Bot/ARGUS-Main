import { RECEIPT_CANDLE_MS, RECEIPT_CLOSE_LAG_MS, RECEIPT_WINDOW_MS } from '../../shared/call-receipt.ts';
import type { CallReceiptHistory } from '../../shared/types.ts';
import { paintReceiptFrame, paintReceiptMark, type ReceiptTheme } from './call-receipt-art.ts';
import { formatPriceChange, pricePlot, usdPrice } from './price-plot.ts';

export interface ReceiptShare {
  receipt: CallReceiptHistory;
  postedAt: number;
  mint: string;
  post: string | null;
  label: string;
}

type Palette = ReturnType<typeof paintReceiptFrame>;

const WIDTH = 1200;
const HEIGHT = 675;
const LEFT = 44;
const RIGHT = WIDTH - LEFT;
const SANS = '"Argus Chakra", "Chakra Petch", sans-serif';
const MONO = '"Argus Mono", "Share Tech Mono", monospace';
const utcDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
});
const utcTime = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
});

function beforeLabel(receipt: CallReceiptHistory, postedAt: number) {
  if (receipt.beforePct == null) return 'Before the post';
  if (receipt.beforeFrom == null) return '1 hour before';
  const minutes = Math.floor((postedAt - receipt.beforeFrom) / RECEIPT_CANDLE_MS);
  return minutes >= 1 ? `${minutes} min before` : 'Under 1 min before';
}

export function receiptValues(receipt: CallReceiptHistory, postedAt: number) {
  return {
    before: receipt.beforePct == null ? 'Unavailable' : formatPriceChange(receipt.beforePct),
    beforeLabel: beforeLabel(receipt, postedAt),
    after: receipt.afterPct == null ? '—' : formatPriceChange(receipt.afterPct),
    afterLabel: receipt.complete ? '1 hour after' : 'Since the post',
  };
}

function safeLabel(label: string) {
  return Array.from(label.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim())
    .slice(0, 80)
    .join('');
}

export function receiptNotes(receipt: CallReceiptHistory, dateFormat: Intl.DateTimeFormat) {
  const status = receipt.complete
    ? 'USD candle closes'
    : receipt.afterPct == null
      ? 'Waiting for first close'
      : `As of ${dateFormat.format(receipt.asOf)}`;
  return [status, ...coverageNotes(receipt)];
}

function coverageNotes(receipt: CallReceiptHistory) {
  const notes = [];
  if (receipt.beforeFrom != null) notes.push('Limited pre-post history');
  if (receipt.points.some(({ time }, i, points) => i > 0 && time - points[i - 1]!.time > RECEIPT_CLOSE_LAG_MS)) {
    notes.push('Gaps mark missing candles');
  }
  return notes;
}

export function receiptSummary(share: ReceiptShare) {
  const { after, afterLabel, before, beforeLabel } = receiptValues(share.receipt, share.postedAt);
  const details = [`Posted ${utcDate.format(share.postedAt)}`, ...receiptNotes(share.receipt, utcDate)];
  return [
    `Argus Call Receipt · ${safeLabel(share.label) || 'Solana token'}`,
    'Token price change',
    `${beforeLabel}: ${before}`,
    `${afterLabel}: ${after}`,
    details.join(' · '),
    `Verified Solana contract: ${share.mint}`,
    share.post,
  ]
    .filter(Boolean)
    .join('\n');
}

function text(
  context: CanvasRenderingContext2D,
  value: string,
  x: number,
  y: number,
  font: string,
  color: string,
  maxWidth?: number,
) {
  context.font = font;
  context.fillStyle = color;
  if (maxWidth === undefined) context.fillText(value, x, y);
  else context.fillText(value, x, y, maxWidth);
}

function box(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  fill: string,
  edge: string,
) {
  context.beginPath();
  context.roundRect(x, y, width, height, 12);
  context.fillStyle = fill;
  context.fill();
  context.strokeStyle = edge;
  context.lineWidth = 1;
  context.stroke();
}

function paintTokenLabel(context: CanvasRenderingContext2D, label: string, palette: Palette) {
  const maxWidth = 570;
  const name = safeLabel(label) || 'Solana token';
  context.font = `700 70px ${SANS}`;
  const size = Math.max(42, Math.min(70, Math.floor((70 * maxWidth) / context.measureText(name).width)));
  const font = `700 ${size}px ${SANS}`;
  context.font = font;
  if (context.measureText(name).width <= maxWidth) {
    text(context, name, LEFT, 145, font, palette.ink);
    return;
  }
  const characters = Array.from(name);
  while (context.measureText(`${characters.join('')}…`).width > maxWidth) characters.pop();
  text(context, `${characters.join('')}…`, LEFT, 145, font, palette.ink);
}

function paintChart(context: CanvasRenderingContext2D, { receipt, postedAt }: ReceiptShare, palette: Palette) {
  const x = LEFT + 16;
  const y = 364;
  const width = RIGHT - LEFT - 32;
  const height = 139;
  const before = receipt.beforeFrom ?? (receipt.beforePct == null ? postedAt : postedAt - RECEIPT_WINDOW_MS);
  const from = Math.min(before, receipt.points[0]?.time ?? postedAt);
  const last = receipt.points.at(-1);
  const to = Math.max(
    postedAt + (receipt.complete ? RECEIPT_WINDOW_MS : RECEIPT_CANDLE_MS),
    last?.time ?? receipt.asOf,
  );
  const plot = pricePlot(receipt.points, from, to, RECEIPT_CLOSE_LAG_MS);
  const marker = x + (parseFloat(plot.position(postedAt)) / 100) * width;
  box(context, LEFT, 324, RIGHT - LEFT, 216, palette.chart, palette.edge);
  text(context, 'TOKEN PRICE (USD)', x, 350, `700 20px ${SANS}`, palette.ink);
  if (last) {
    context.textAlign = 'right';
    const close = `Last close ${usdPrice.format(last.priceUsd)} · ${utcTime.format(last.time)}`;
    text(context, close, x + width, 350, `19px ${MONO}`, palette.muted, width - 260);
    context.textAlign = 'left';
  }

  context.fillStyle = `${palette.accent}0e`;
  context.fillRect(marker, y, x + width - marker, height);
  context.strokeStyle = `${palette.edge}70`;
  context.lineWidth = 1;
  for (let row = 0; row <= 4; row++) {
    context.beginPath();
    context.moveTo(x, y + (height * row) / 4);
    context.lineTo(x + width, y + (height * row) / 4);
    context.stroke();
  }
  context.drawImage(plot.canvas, x, y + 25, width, height - 25);
  context.strokeStyle = palette.marker;
  context.setLineDash([5, 5]);
  context.beginPath();
  context.moveTo(marker, y);
  context.lineTo(marker, y + height);
  context.stroke();
  context.setLineDash([]);
  const tagWidth = 178;
  const tagX = Math.min(Math.max(marker - tagWidth / 2, x), x + width - tagWidth);
  box(context, tagX, y + 2, tagWidth, 25, palette.panel, palette.marker);
  context.textAlign = 'center';
  text(context, 'POST PUBLISHED', tagX + tagWidth / 2, y + 20, `19px ${MONO}`, palette.ink);
  context.textAlign = 'left';
  text(context, utcTime.format(from), x, 526, `18px ${MONO}`, palette.muted);
  context.textAlign = 'right';
  text(context, utcTime.format(to), x + width, 526, `18px ${MONO}`, palette.muted);
  context.textAlign = 'left';
}

function paintMetric(
  context: CanvasRenderingContext2D,
  x: number,
  { label, value, percent }: { label: string; value: string; percent: number | null },
  palette: Palette,
) {
  box(context, x, 168, 546, 140, palette.panel, palette.edge);
  text(context, label.toUpperCase(), x + 20, 198, `22px ${MONO}`, palette.accent);
  const color = percent == null || percent === 0 ? palette.ink : percent > 0 ? '#78ffb7' : '#ff8dab';
  const size = percent == null ? 54 : 86;
  text(context, value, x + 18, 281, `700 ${size}px ${SANS}`, color, 506);
}

export async function receiptImage(share: ReceiptShare, theme: ReceiptTheme = 'signal'): Promise<Blob> {
  const { receipt, postedAt, mint, post, label } = share;
  const { before, beforeLabel, after, afterLabel } = receiptValues(receipt, postedAt);
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Image rendering unavailable');
  await Promise.all([`700 70px ${SANS}`, `22px ${MONO}`].map((font) => document.fonts?.load(font).catch(() => [])));

  const palette = paintReceiptFrame(context, WIDTH, HEIGHT, theme);
  paintReceiptMark(context, LEFT, 39, palette.ink);
  text(context, 'ARGUS', LEFT + 47, 66, `700 30px ${SANS}`, palette.ink);
  paintTokenLabel(context, label, palette);
  context.textAlign = 'right';
  text(context, 'CALL RECEIPT', RIGHT, 66, `700 26px ${SANS}`, palette.ink);
  text(context, `Posted ${utcDate.format(postedAt)}`, RIGHT, 96, `20px ${MONO}`, palette.muted);
  text(context, 'TOKEN PRICE CHANGE', RIGHT, 144, `700 22px ${SANS}`, palette.accent);
  context.textAlign = 'left';
  paintMetric(context, LEFT, { label: beforeLabel, value: before, percent: receipt.beforePct }, palette);
  paintMetric(context, 610, { label: afterLabel, value: after, percent: receipt.afterPct }, palette);
  paintChart(context, share, palette);

  text(context, 'SOLANA CONTRACT', LEFT, 573, `19px ${MONO}`, palette.accent);
  text(context, mint, LEFT, 600, `24px ${MONO}`, palette.ink, RIGHT - LEFT);
  if (post) text(context, post, LEFT, 632, `20px ${MONO}`, palette.muted, 776);
  context.textAlign = 'right';
  const notes = coverageNotes(receipt);
  if (receipt.afterPct == null) notes.unshift('Waiting for first close');
  text(context, notes.join(' · '), RIGHT, 573, `19px ${MONO}`, palette.muted, 850);
  text(context, 'PRICE DATA / MOBULA', RIGHT, 632, `18px ${MONO}`, palette.accent);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not render a PNG'))), 'image/png');
  });
}
