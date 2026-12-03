import { h } from './hud-elements.ts';

export interface PricePoint {
  time: number;
  priceUsd: number;
}

export const chartDate = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
export const usdPrice = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumSignificantDigits: 4,
});
const percent = new Intl.NumberFormat('en-US', {
  style: 'percent',
  signDisplay: 'exceptZero',
  maximumFractionDigits: 1,
});
export const formatPriceChange = (value: number) => percent.format(value / 100);

function priceSegments(points: PricePoint[], maxGap: number | undefined): PricePoint[][] {
  if (maxGap == null) return [points];
  const segments: PricePoint[][] = [];
  let segment: PricePoint[] = [];
  for (const point of points) {
    const previous = segment.at(-1);
    if (previous && point.time - previous.time > maxGap) {
      segments.push(segment);
      segment = [];
    }
    segment.push(point);
  }
  if (segment.length) segments.push(segment);
  return segments;
}

export function pricePlot(points: PricePoint[], from: number, to: number, maxGap?: number) {
  const width = 640;
  const height = 168;
  const pad = 8;
  const span = Math.max(1, to - from);
  const x = (time: number) => pad + ((time - from) / span) * (width - 2 * pad);
  const position = (time: number) => `${(x(time) / width) * 100}%`;
  const timeAt = (fraction: number) => from + ((fraction * width - pad) / (width - 2 * pad)) * span;
  const canvas = h('canvas', { width: String(width), height: String(height), 'aria-hidden': 'true' });
  const context = canvas.getContext('2d');
  if (context && points.length) {
    const values = points.map(({ priceUsd }) => priceUsd);
    const min = Math.min(...values);
    const range = Math.max(...values) - min;
    const y = (price: number) => (range ? height - pad - ((price - min) / range) * (height - 2 * pad) : height / 2);
    context.strokeStyle = '#b48cff';
    context.lineWidth = 2.5;
    context.lineJoin = 'round';
    const gradient = context.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, '#761cf466');
    gradient.addColorStop(1, '#761cf400');
    for (const segment of priceSegments(points, maxGap)) {
      const first = segment[0]!;
      const last = segment.at(-1)!;
      context.beginPath();
      if (first === last) {
        context.arc(x(first.time), y(first.priceUsd), 3, 0, Math.PI * 2);
        context.fillStyle = '#b48cff';
        context.fill();
        continue;
      }
      context.moveTo(x(first.time), y(first.priceUsd));
      for (const point of segment.slice(1)) context.lineTo(x(point.time), y(point.priceUsd));
      context.stroke();
      context.lineTo(x(last.time), height);
      context.lineTo(x(first.time), height);
      context.closePath();
      context.fillStyle = gradient;
      context.fill();
    }
  }
  return { canvas, position, timeAt, drawn: Boolean(context) };
}
