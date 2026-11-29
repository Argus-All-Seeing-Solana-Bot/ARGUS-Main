import type { Candidate, LookupResult } from '../../shared/types.ts';

const KIND_TEXT: Record<string, string> = {
  explicit_address: 'address in post',
  token_link: 'token link in post',
  linked_post: 'links this post',
  same_artwork: 'same artwork',
  similar_artwork: 'similar artwork',
  ticker_text: 'ticker only',
};

function line(c: Candidate): string {
  const ev = c.evidence[0]!;
  let what = KIND_TEXT[ev.kind] ?? ev.kind;
  if (ev.scope === 'quoted') what = `${what.replace(' in post', '')}, quoted post`;
  const tag = c.symbol ? `$${c.symbol}` : 'Unnamed token';
  return `${tag} ${c.mint} (${what})`;
}

/** Plain text a user can paste into an X reply. */
export function formatFindings(r: LookupResult): string {
  const out: string[] = [];
  if (r.verdict === 'no_reliable_match') {
    out.push(`Argus: no reliable match in the current index (${r.coverage.tokens.toLocaleString('en-US')} tokens searched).`);
  } else if (r.verdict === 'incomplete') {
    const down = r.providers.filter((p) => p.state === 'unavailable' || p.state === 'degraded').map((p) => p.provider.replace('_', ' '));
    out.push(`Argus: search incomplete (${down.join(', ')} unavailable). No match in what could be checked.`);
  } else {
    out.push(r.verdict === 'match' ? 'Argus findings:' : 'Argus findings (ambiguous, check each):');
    for (const c of r.candidates.slice(0, 4)) out.push(line(c));
    if (r.candidates.length > 4) out.push(`+${r.candidates.length - 4} more`);
    for (const c of r.conflicts.slice(0, 1)) out.push(`Conflict: ${c}`);
    if (r.candidates.some((c) => c.evidence.some((e) => ['same_artwork', 'similar_artwork', 'linked_post'].includes(e.kind))))
      out.push('Shared artwork or a token linking the post is not proof of endorsement.');
  }
  return out.join('\n');
}
