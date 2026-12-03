import type { EvidenceScope } from '../../shared/types.ts';
import { isSolanaAddressFormat } from '../../shared/solana.ts';

// Common English words that never make a useful token search.
const STOP = new Set(
  (
    'a an the and or but if then so of to in on at by for with from as is are was were be been being am do does did done have has had ' +
    'i me my we us our you your he him his she her it its they them their this that these those there here what which who whom whose ' +
    'when where why how all any both each few more most other some such no nor not only own same than too very can will just should ' +
    'now new also apparently really literally actually still even ever never always again about into over after before up down out off ' +
    'like get got go going gonna make made say said says see seen look looking know think thought want need let lets im its dont cant ' +
    'wont thats whats today yesterday tomorrow time day days year people guys everyone someone something nothing thing things way lot ' +
    'kids calling called call one two three first last next back big little good great best much many well yes yeah lol lmao gm gn wow'
  ).split(/\s+/),
);

export interface DiscoveryText {
  scope: EvidenceScope;
  text: string;
  cashtags: string[];
}

export function normalizeSearchText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function withoutUrls(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, ' ').replace(/\b[A-Za-z0-9.-]+\.[A-Za-z]{2,}\/\S*/g, ' ');
}

function titlePhrase(lines: string[]): string | undefined {
  for (const line of lines) {
    const phrases = line.split(' ').reduce<string[][]>(
      (parts, word) => {
        if (/^\p{Lu}[\p{L}\p{N}]{2,}$/u.test(word) && !STOP.has(word.toLowerCase())) parts.at(-1)!.push(word);
        else if (parts.at(-1)!.length) parts.push([]);
        return parts;
      },
      [[]],
    );
    const phrase = phrases.find((p) => p.length >= 2);
    if (phrase) return phrase.slice(0, 4).join(' ');
  }
  return undefined;
}

function sectionQueries({ text, cashtags }: DiscoveryText): string[] {
  const out = new Map<string, string>();
  const push = (q: string, minLength = 3) => {
    const term = q.replace(/\s+/g, ' ').trim();
    const key = normalizeSearchText(term);
    if (key.length >= minLength && term.length <= 40 && !out.has(key)) out.set(key, term);
  };
  const withoutLinks = withoutUrls(text);
  const clean = (value: string) =>
    value
      .replace(/[@#$][\p{L}\p{N}_]+/gu, ' ')
      .replace(/\b[A-Za-z0-9]{32,44}\b/g, (s) => (isSolanaAddressFormat(s) ? ' ' : s))
      .replace(/[^\p{L}\p{N}\s'’-]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  for (const match of withoutLinks.matchAll(
    /[“"‘«]([^“”"‘’«»\n]{2,40})[”"’»]|(?<![\p{L}\p{N}])'([^'\n]{2,40})'(?![\p{L}\p{N}])/gu,
  )) {
    const phrase = (match[1] ?? match[2] ?? '').trim();
    if (phrase.split(/\s+/).length <= 5) push(phrase);
  }
  for (const tag of cashtags.slice(0, 3)) push(tag, 1);
  for (const match of withoutLinks.matchAll(/(?<![\p{L}\p{N}_])#([\p{L}][\p{L}\p{N}_]{2,30})/gu)) push(match[1]!);

  const lines = withoutLinks.split('\n').map(clean).filter(Boolean);
  const firstWords = lines[0]?.split(' ') ?? [];
  if (firstWords.length <= 6 && firstWords.some((w) => !STOP.has(w.toLowerCase()) && /\p{L}/u.test(w)))
    push(firstWords.join(' '));
  const joined = lines.join(' ');
  const words = joined.split(' ');

  const scored = new Map<string, { word: string; score: number; count: number }>();
  words.forEach((word, i) => {
    const w = word.replace(/['’]s$/i, '');
    const key = normalizeSearchText(w);
    if (key.length < 3 || STOP.has(key) || !/\p{L}/u.test(key)) return;
    const capitalized = i > 0 && /^\p{Lu}/u.test(w);
    const allCaps = /^\p{Lu}{3,}$/u.test(w);
    const score = (capitalized || allCaps ? 2 : 0) + Math.min(key.length, 10) / 10;
    const previous = scored.get(key);
    scored.set(key, {
      word: previous && previous.score >= score ? previous.word : w,
      score: Math.max(score, previous?.score ?? 0),
      count: (previous?.count ?? 0) + 1,
    });
  });
  const weight = ({ score, count }: { score: number; count: number }) => score + Math.min(count - 1, 2) * 0.5;
  for (const { word } of [...scored.values()].sort((a, b) => weight(b) - weight(a)).slice(0, 3)) push(word);
  const phrase = titlePhrase(lines);
  if (phrase) push(phrase);
  return [...out.values()];
}

export function discoveryQueries(texts: DiscoveryText[]): string[] {
  const focal = texts.filter((s) => s.scope === 'post').flatMap(sectionQueries);
  const quoted = texts.filter((s) => s.scope === 'quoted').flatMap(sectionQueries);
  const used = new Set(focal.map(normalizeSearchText));
  const quoteTerms = quoted.filter((term) => !used.has(normalizeSearchText(term))).slice(0, focal.length ? 1 : 5);
  return [...focal.slice(0, 5 - quoteTerms.length), ...quoteTerms];
}

/** Time encoded in an X snowflake. */
export { xPostTime as postTimeMs } from '../../shared/x-post.ts';
