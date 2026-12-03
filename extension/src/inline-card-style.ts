// Inline token card shown under posts on X (inside a shadow root).
// Brand: near-black glass with a violet edge, ivory type, Chakra Petch + Share Tech Mono
// (registered on the page as "Argus Chakra" / "Argus Mono" by brand-fonts.ts).
export const INLINE_CARD_STYLE = `
  :host { display: block; min-width: 0; margin-block: 8px 6px; }
  :host([hidden]), [hidden] { display: none !important; }
  *, *::before, *::after { box-sizing: border-box; }
  .inline-card {
    --bg: #0b0812;
    --bg-2: #120c1c;
    --edge: rgba(163, 112, 255, .32);
    --rule: rgba(250, 238, 215, .09);
    --text: #faeed7;
    --muted: #9d93a9;
    --accent: #a370ff;
    --violet: #761cf4;
    --up: #5bf0a2;
    --down: #ff6b8a;
    --sans: "Argus Chakra", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --mono: "Argus Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    /* names the KOL and holder views read */
    --line: rgba(250, 238, 215, .1);
    --lavender: #a370ff;
    --surface: #120c1c;
    --inset: #08060d;
    color-scheme: dark;
    container-type: inline-size;
    color: var(--text);
    font: 500 12.5px/1.45 var(--sans);
    text-align: left;
    -webkit-font-smoothing: antialiased;
  }
  button, a, summary { -webkit-tap-highlight-color: transparent; }
  button, a { color: inherit; font: inherit; }
  button { cursor: pointer; }
  button:focus-visible, a:focus-visible, summary:focus-visible { outline: 1.5px solid var(--accent); outline-offset: -2px; }
  p, dl, dd, figure, ul { margin: 0; }
  svg { width: 14px; height: 14px; flex: none; }
  .preview { display: grid; gap: 6px; }
  .selected-token:empty { display: none; }

  /* the card */
  .token {
    position: relative;
    min-width: 0;
    overflow: hidden;
    border-radius: 10px;
    background:
      radial-gradient(120% 140% at 0% 0%, rgba(118, 28, 244, .2), transparent 55%),
      linear-gradient(180deg, var(--bg-2), var(--bg));
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, .07),
      inset 0 0 0 1px var(--edge),
      0 10px 30px -18px rgba(118, 28, 244, .7);
  }

  /* collapsed strip */
  .strip {
    width: 100%;
    min-width: 0;
    min-height: 40px;
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 6px 11px;
    border: 0;
    background: transparent;
    text-align: left;
    cursor: pointer;
    user-select: none;
    transition: background .18s ease;
  }
  .strip:hover, .strip[aria-expanded="true"] { background: rgba(250, 238, 215, .035); }
  .strip > .argus-mark { width: 19px; height: 17px; color: var(--text); filter: drop-shadow(0 0 6px rgba(118, 28, 244, .7)); }
  .strip > svg:last-child { margin-inline-start: auto; color: var(--muted); transition: transform .22s ease, color .18s ease; }
  .strip:hover > svg:last-child { color: var(--text); }
  .strip[aria-expanded="true"] > svg:last-child { transform: rotate(90deg); color: var(--accent); }
  .token-label, .choice strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .token-label { font-size: 13.5px; font-weight: 700; letter-spacing: .01em; }
  .key-stat, .secondary-stat, .return { font: 400 11.5px/1 var(--mono); letter-spacing: .02em; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .key-stat { color: var(--text); }
  .secondary-stat { color: var(--muted); }
  .return { color: var(--muted); }
  .return[data-direction="up"] { color: var(--up); text-shadow: 0 0 10px rgba(91, 240, 162, .35); }
  .return[data-direction="down"] { color: var(--down); }
  .match-source {
    padding: 3px 7px; border-radius: 999px;
    background: rgba(118, 28, 244, .14); box-shadow: inset 0 0 0 1px rgba(163, 112, 255, .3);
    color: #cdb4ff; font: 400 10px/1 var(--mono); letter-spacing: .1em; text-transform: uppercase; white-space: nowrap;
  }
  .chart-slot:empty { display: none; }
  .chart-slot > .empty { padding: 4px 11px; border-top: 1px solid var(--rule); }

  /* expanded body */
  .body { display: grid; gap: 10px; padding: 11px; border-top: 1px solid var(--rule); }
  .token-name { overflow: hidden; color: var(--text); font-size: 14px; font-weight: 700; text-overflow: ellipsis; white-space: nowrap; }

  /* price history */
  .history {
    display: grid;
    gap: 5px;
    min-width: 0;
    padding: 8px 11px 9px;
    border-top: 1px solid var(--rule);
    background: rgba(0, 0, 0, .22);
  }
  .history figcaption, .axis { display: flex; justify-content: space-between; align-items: baseline; gap: 7px; }
  .history figcaption { min-height: 18px; color: var(--muted); font: 400 10px/1.3 var(--mono); letter-spacing: .1em; text-transform: uppercase; }
  .history figcaption strong { color: var(--text); font: 700 13px/1 var(--sans); letter-spacing: 0; text-transform: none; font-variant-numeric: tabular-nums; }
  .axis { color: var(--muted); font: 400 9.5px/1 var(--mono); letter-spacing: .04em; }
  .plot {
    position: relative;
    height: 64px;
    background: repeating-linear-gradient(to bottom, transparent 0 calc(25% - 1px), rgba(250, 238, 215, .06) calc(25% - 1px) 25%);
  }
  .expanded .plot { height: 116px; }
  .history .empty { display: none; }
  .expanded .history .empty { display: block; }
  canvas { display: block; width: 100%; height: 100%; }
  .post-line, .cursor {
    position: absolute;
    top: 0;
    bottom: 0;
    pointer-events: none;
  }
  .post-line { left: var(--post-marker); border-left: 1px dashed var(--accent); opacity: .85; }
  .cursor { border-left: 1px solid rgba(250, 238, 215, .55); }
  .post-label {
    position: absolute;
    top: 2px;
    left: clamp(42px, var(--post-marker), calc(100% - 42px));
    transform: translateX(-50%);
    padding: 2px 6px;
    border-radius: 999px;
    background: rgba(118, 28, 244, .85);
    box-shadow: 0 0 12px rgba(118, 28, 244, .6);
    color: #fff;
    font: 400 9.5px/1.2 var(--mono);
    letter-spacing: .08em;
    text-transform: uppercase;
    white-space: nowrap;
    pointer-events: none;
  }

  /* figures */
  .figures {
    display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 1px;
    overflow: hidden; border-radius: 6px; background: var(--rule); box-shadow: inset 0 0 0 1px var(--rule);
  }
  .figures > div { min-width: 0; padding: 7px 7px 8px; background: #0e0a16; }
  .figures dt { color: var(--muted); font: 400 9.5px/1.3 var(--mono); letter-spacing: .1em; text-transform: uppercase; }
  .figures dd { overflow: hidden; margin-top: 2px; font-size: 13px; font-weight: 700; font-variant-numeric: tabular-nums; text-overflow: ellipsis; }

  /* contract */
  .address-line {
    display: flex; align-items: center; gap: 8px; min-width: 0;
    padding-inline-start: 9px; border-radius: 6px;
    background: rgba(0, 0, 0, .35); box-shadow: inset 0 0 0 1px var(--rule);
  }
  .address-tag { color: var(--muted); font: 400 9.5px/1 var(--mono); letter-spacing: .1em; text-transform: uppercase; white-space: nowrap; }
  code { color: var(--text); font: 400 12px/1.5 var(--mono); letter-spacing: .02em; }
  .address-line code { display: flex; flex: 1; min-width: 0; }
  .address-start { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .address-end { flex: none; }
  .icon-button {
    display: grid; flex: none; place-items: center; width: 32px; min-height: 30px; padding: 0;
    border: 0; border-radius: 0 6px 6px 0; background: rgba(118, 28, 244, .14); color: #cdb4ff;
    transition: background .18s ease, color .18s ease;
  }
  .icon-button:hover { background: rgba(118, 28, 244, .32); color: #fff; }

  /* trade destinations: the first is the ivory slab, the rest are glass */
  .destinations { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 5px; }
  .destinations a {
    display: inline-flex; align-items: center; justify-content: center; min-height: 32px; gap: 6px; padding: 4px 7px;
    border-radius: 6px; background: rgba(250, 238, 215, .04); box-shadow: inset 0 0 0 1px var(--rule);
    text-decoration: none; font-size: 11.5px; font-weight: 600;
    transition: background .18s ease, box-shadow .18s ease, color .18s ease;
  }
  .destinations a:hover { background: rgba(250, 238, 215, .08); box-shadow: inset 0 0 0 1px rgba(250, 238, 215, .28); }
  .destinations a:first-child { background: var(--text); color: #0b0811; box-shadow: 0 8px 22px -12px rgba(250, 238, 215, .6); }
  .destinations a:first-child:hover { background: #fff; }
  .destinations a svg { width: 10px; height: 10px; color: var(--muted); }
  .destinations a:first-child svg { color: #0b0811; opacity: .6; }
  .brand-icon { display: block; width: 14px; height: 14px; object-fit: contain; }

  .empty { color: var(--muted); font-size: 11.5px; }
  .pending { background: rgba(0, 0, 0, .22); }
  .quiet {
    display: inline-flex; align-items: center; gap: 5px; min-height: 26px; padding: 3px 4px;
    border: 0; background: transparent; color: var(--accent); font-weight: 600; text-align: left;
    transition: color .18s ease;
  }
  .quiet:hover { color: var(--text); text-decoration: underline; text-underline-offset: 3px; }
  .call-actions .saved-call-save { padding-inline: 8px; border: 1px solid var(--rule); border-radius: 6px; }
  .call-actions .saved-call-save svg { width: 14px; height: 14px; }
  .call-actions .saved-call-save[aria-disabled=true] { cursor: default; }

  /* notices and the token picker */
  .notice, .picker > summary {
    display: flex; align-items: center; gap: 7px; width: fit-content; max-width: 100%;
    padding: 4px 9px; border-radius: 999px;
    background: linear-gradient(180deg, rgba(28, 18, 44, .92), rgba(11, 8, 18, .92));
    box-shadow: inset 0 0 0 1px var(--edge);
    color: var(--muted); font: 400 11px/1.3 var(--mono); letter-spacing: .04em;
  }
  .notice { flex-wrap: wrap; }
  .picker { margin: 0; }
  .picker > summary { min-height: 28px; padding: 4px 11px; list-style: none; cursor: pointer; color: #cdb4ff; }
  .picker > summary:hover { color: var(--text); }
  .picker > summary::-webkit-details-marker { display: none; }
  .choices { display: grid; gap: 4px; margin-top: 5px; }
  .choice {
    display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 34px; padding: 4px 10px;
    border: 0; border-radius: 8px; background: linear-gradient(180deg, var(--bg-2), var(--bg));
    box-shadow: inset 0 0 0 1px var(--rule); text-align: left;
    transition: box-shadow .18s ease;
  }
  .choice:hover { box-shadow: inset 0 0 0 1px var(--edge), 0 0 18px -8px rgba(118, 28, 244, .8); }
  .choice > code { color: var(--muted); white-space: nowrap; }
  .choice > .secondary-stat { margin-inline-start: auto; }
  .copy-status:not(.copy-error) { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; white-space: nowrap; }
  .copy-error { padding: 4px 9px; color: var(--down); background: var(--bg); border-radius: 6px; }

  /* call receipt */
  .call-receipt {
    display: grid;
    gap: 7px;
    min-width: 0;
    padding: 9px 11px 10px;
    border-top: 1px solid var(--rule);
    background: radial-gradient(100% 120% at 100% 0%, rgba(118, 28, 244, .14), transparent 60%);
  }
  .call-receipt h3 {
    margin: 0;
    color: #cdb4ff;
    font: 400 10.5px/1.3 var(--mono);
    letter-spacing: .14em;
    text-transform: uppercase;
  }
  .receipt-metrics {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .receipt-metrics > div { min-width: 0; padding-inline-start: 9px; border-inline-start: 1px solid var(--edge); }
  .receipt-metrics dt, .receipt-context, .receipt-status { color: var(--muted); font: 400 10px/1.35 var(--mono); letter-spacing: .06em; }
  .receipt-metrics dd {
    overflow: hidden;
    font-size: 19px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    letter-spacing: -.01em;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .receipt-metrics dd[data-direction="up"] { color: var(--up); text-shadow: 0 0 14px rgba(91, 240, 162, .3); }
  .receipt-metrics dd[data-direction="down"] { color: var(--down); }
  .receipt-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; }
  .receipt-actions a { text-decoration: none; }
  .receipt-actions svg { width: 12px; height: 12px; }
  .receipt-style { display: inline-flex; align-items: center; gap: 5px; color: var(--muted); font: 400 11px/1.3 var(--mono); }
  .receipt-style select {
    min-height: 28px;
    padding: 3px 4px 3px 7px;
    border: 1px solid var(--edge);
    border-radius: 6px;
    color: var(--text);
    background: var(--bg);
    font: inherit;
    cursor: pointer;
  }
  .receipt-style select:focus-visible { outline: 1.5px solid var(--accent); outline-offset: 2px; }
  .receipt-copy {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 28px;
    padding: 4px 10px;
    border: 0;
    border-radius: 6px;
    background: var(--text);
    color: #0b0811;
    font-weight: 700;
    transition: background .18s ease;
  }
  .receipt-copy:hover { background: #fff; }
  .receipt-actions [aria-disabled="true"] { cursor: progress; }
  .receipt-status:empty { position: absolute; width: 1px; height: 1px; overflow: hidden; }

  /* KOL and holder views read --line, --muted, --lavender, --surface, --inset above */
  .inline-card .argus-kols, .inline-card .argus-holders { padding-inline: 11px; }
  .inline-card .argus-kols > summary, .inline-card .argus-holders > summary { font: 400 10.5px/1 var(--mono); letter-spacing: .12em; text-transform: uppercase; color: var(--text); min-height: 32px; }
  .inline-card .argus-kol, .inline-card .argus-holder { border-radius: 6px; box-shadow: inset 0 0 0 1px var(--rule); }
  .inline-card :is(.argus-kol-state, .argus-kol-metrics dt, .argus-kols-note, .argus-holders-note, .argus-holder-stats dt) { font-family: var(--mono); letter-spacing: .05em; }
  .inline-card .argus-holder-stats { border-radius: 6px; overflow: hidden; }
  .inline-card :is(.argus-holder-stats dd, .argus-kol-metrics dd) { font-weight: 700; }

  @container (max-width: 440px) {
    .match-source { display: none; }
  }
  @container (max-width: 380px) {
    .destinations { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @container (max-width: 340px) {
    .strip { gap: 7px; }
    .strip .secondary-stat, .return-label { display: none; }
    .figures { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .figures > div:last-child { grid-column: span 2; }
  }
`;
