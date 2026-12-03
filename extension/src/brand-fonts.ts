// Registers the bundled brand fonts on x.com under Argus-only family names, so the
// in-page button and inline cards (shadow DOM) can use them without affecting X.
// The bytes are read from the extension and handed to the FontFace API directly,
// so nothing is fetched from the network and X's font policy is not involved.
const FACES = [
  ['Argus Chakra', 'fonts/chakra-petch-400.woff2', '400'],
  ['Argus Chakra', 'fonts/chakra-petch-500.woff2', '500'],
  ['Argus Chakra', 'fonts/chakra-petch-600.woff2', '600'],
  ['Argus Chakra', 'fonts/chakra-petch-700.woff2', '700'],
  ['Argus Mono', 'fonts/share-tech-mono-400.woff2', '400'],
] as const;

let started = false;

export function loadBrandFonts() {
  if (started || typeof FontFace === 'undefined') return;
  started = true;
  for (const [family, path, weight] of FACES) {
    fetch(chrome.runtime.getURL(path))
      .then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(new Error(String(response.status)))))
      .then((bytes) => new FontFace(family, bytes, { weight, style: 'normal', display: 'swap' }).load())
      .then((face) => document.fonts.add(face))
      .catch(() => {
        // Missing fonts fall back to the system stack; the UI still works.
      });
  }
}
