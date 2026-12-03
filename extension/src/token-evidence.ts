import { findAddressesInText, MAX_INLINE_ADDRESSES, parseTokenLink } from '../../shared/solana.ts';
import type { InlinePreviewRequest } from '../../shared/types.ts';

type Reference = InlinePreviewRequest['references'][number];

export function boundedText(element: Element, include?: (node: Element) => boolean): string {
  if (!include && !element.querySelector('br')) return (element.textContent ?? '').slice(0, 10_000);
  const walker = element.ownerDocument.createTreeWalker(element);
  let content = '';
  for (let node = walker.nextNode(); node && content.length < 10_000; node = walker.nextNode()) {
    if (include && node.parentElement && !include(node.parentElement)) continue;
    if (node.nodeName === 'BR') content += '\n';
    else if (node.nodeType === 3) content += node.nodeValue ?? '';
  }
  return content.slice(0, 10_000);
}

export function createTokenReferences() {
  const references = new Map<string, Reference>();
  const add = ({ address, role, canonical }: Reference) => {
    const key = `${address}:${canonical}`;
    const prior = references.get(key);
    references.set(key, { address, role: prior && prior.role !== role ? 'either' : role, canonical });
  };
  return {
    readText(text: string) {
      for (const hit of findAddressesInText(text)) {
        if (hit.valid) add({ address: hit.value, role: 'either', canonical: true });
      }
    },
    readLink(anchor: Element) {
      for (const value of [
        anchor.getAttribute('href'),
        anchor.getAttribute('data-expanded-url'),
        anchor.getAttribute('title'),
        anchor.textContent?.trim().replace(/…$/, ''),
      ]) {
        if (!value || value.length > 2048) continue;
        const parsed = parseTokenLink(value);
        if (!parsed) continue;
        add(parsed);
        break;
      }
    },
    list: () => [...references.values()].slice(0, MAX_INLINE_ADDRESSES),
  };
}
