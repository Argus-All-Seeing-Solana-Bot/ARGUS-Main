import { h } from './hud-elements.ts';

const marks = {
  axiom: 'axiom.png',
  gmgn: 'gmgn.png',
  pumpfun: 'pumpfun.png',
  jupiter: 'jupiter.png',
  x: 'x.png',
  solscan: 'solscan.png',
  telegram: 'telegram.png',
} as const;

export function brandMark(brand: keyof typeof marks) {
  return h('img', { class: 'brand-icon', src: `brands/${marks[brand]}`, alt: '', width: '18', height: '18' });
}
