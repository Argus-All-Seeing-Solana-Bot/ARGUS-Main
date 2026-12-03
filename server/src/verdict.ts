import type { Candidate, PostImageReport, Verdict } from '../../shared/types.ts';
import { NO_RELIABLE_MATCH } from '../../shared/types.ts';
import { shortMint } from '../../shared/solana.ts';
import { isArtwork, isNamed } from './evidence.ts';

export function decide(
  cands: Candidate[],
  degraded: boolean,
  images: PostImageReport[],
  accountClaims = 0,
): { verdict: Verdict; headline: string; conflicts: string[] } {
  const conflicts: string[] = [];
  const named = cands.filter((c) => c.evidence.some((e) => e.scope === 'post' && isNamed(e)));
  const art = cands.filter((c) => c.evidence.some((e) => e.scope === 'post' && isArtwork(e)));
  const quotedNamed = cands.filter((c) => c.evidence.some((e) => e.scope === 'quoted' && isNamed(e)));
  const linked = cands.filter((c) => c.evidence.some((e) => e.scope === 'post' && e.kind === 'linked_post'));
  const account = cands.filter((c) => c.evidence.some((e) => e.scope === 'post' && e.kind === 'account_ticker'));
  const tag = (c: Candidate) => (c.symbol ? `$${c.symbol}` : shortMint(c.mint));
  const linkedOthers = linked.filter((c) => !named.includes(c));
  if (named.length >= 1 && linkedOthers.length)
    conflicts.push(
      `Also tied to this post: ${linkedOthers.length === 1 ? 'another token links' : `${linkedOthers.length} other tokens link`} to it in their own metadata (${linkedOthers.slice(0, 5).map(tag).join(', ')}). Check the token the post names.`,
    );

  if (named.length > 1)
    conflicts.push(`The post names ${named.length} different tokens: ${named.map(tag).join(', ')}.`);
  const artOthers = art.filter((c) => !named.includes(c));
  if (named.length >= 1 && artOthers.length)
    conflicts.push(
      `The post names ${named.map(tag).join(', ')}, but its image matches ${artOthers.length === 1 ? 'a different token' : `${artOthers.length} other tokens`}: ${artOthers.slice(0, 5).map(tag).join(', ')}${artOthers.length > 5 ? '…' : ''}.`,
    );
  if (quotedNamed.length && named.length && quotedNamed.some((q) => !named.includes(q)))
    conflicts.push(`The quoted post names ${quotedNamed.map(tag).join(', ')}, which differs from what the post names.`);

  if (named.length === 1) {
    const ev = named[0]!.evidence.find((e) => e.scope === 'post' && isNamed(e))!;
    return { verdict: 'match', headline: `${tag(named[0]!)}: ${ev.label}`, conflicts };
  }
  if (named.length)
    return { verdict: 'conflict', headline: `The post names ${named.length} different contracts.`, conflicts };

  if (account.length && accountClaims > 1) {
    return {
      verdict: 'ambiguous',
      headline: `${accountClaims} tokens with a cashtag from this post list the author in their metadata. Review the token contracts.`,
      conflicts,
    };
  }
  const related = [...new Set([...linked, ...art, ...account])];
  if (related.length === 1) {
    const c = related[0]!;
    const same = c.evidence.some((e) => e.scope === 'post' && e.kind === 'same_artwork');
    const isArt = art.includes(c);
    const isLinked = linked.includes(c);
    if (!isArt && !isLinked) {
      return {
        verdict: 'match',
        headline: c.evidence.find((e) => e.kind === 'account_ticker')!.label,
        conflicts,
      };
    }
    const what =
      isLinked && isArt
        ? 'links to this post in its own metadata and uses its image'
        : isLinked
          ? 'links to this post in its own metadata'
          : same
            ? 'uses the same artwork as this image'
            : 'uses artwork resembling this image';
    return {
      verdict: 'match',
      headline: `${tag(c)} ${what}. That ties the token to the post; it is not proof the post endorses it.`,
      conflicts,
    };
  }
  if (related.length > 1) {
    const parts = [
      linked.length ? `${linked.length} link to it in their metadata` : '',
      art.length ? `${art.length} use its image` : '',
      account.length ? `${account.length} match the author and cashtag` : '',
    ]
      .filter(Boolean)
      .join(', ');
    return {
      verdict: 'ambiguous',
      headline: `${related.length} tokens are tied to this post (${parts}). Argus cannot tell which one, if any, the post means.`,
      conflicts,
    };
  }
  if (quotedNamed.length > 1)
    return {
      verdict: 'ambiguous',
      headline: `The quoted post names ${quotedNamed.length} tokens. Review its candidates below.`,
      conflicts,
    };
  if (quotedNamed.length === 1)
    return { verdict: 'match', headline: `The quoted post names ${tag(quotedNamed[0]!)}.`, conflicts };

  if (degraded) {
    const failedImgs = images.filter((i) => i.state === 'failed').length;
    return {
      verdict: 'incomplete',
      headline: `Search incomplete. Some sources${failedImgs ? `, including ${failedImgs} ${failedImgs === 1 ? 'image' : 'images'},` : ''} could not be checked.`,
      conflicts,
    };
  }
  return { verdict: 'no_reliable_match', headline: NO_RELIABLE_MATCH, conflicts };
}
