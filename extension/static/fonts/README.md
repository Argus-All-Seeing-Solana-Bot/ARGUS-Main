# Bundled fonts

Latin subsets (woff2) of the Argus brand fonts, bundled so the extension makes no font requests:

- **Chakra Petch** 400, 500, 600, 700 — by Cadson Demak, SIL Open Font License 1.1
- **Share Tech Mono** 400 — by Carrois Apostrophe, SIL Open Font License 1.1

The font binaries come from Google Fonts (fonts.gstatic.com). Each build includes the original copyright notices and licenses. [Chakra Petch license](chakra-petch-OFL.txt) · [Share Tech Mono license](share-tech-mono-OFL.txt)

The side panel and enable page load them with `@font-face` in `sidepanel.css`.
On x.com, `src/brand-fonts.ts` registers them through the FontFace API as `Argus Chakra` and `Argus Mono`,
so the inline UI can use them without touching X's own fonts.
