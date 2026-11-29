// Types shared by the extension and the API. Keep this file free of runtime
// dependencies so both sides can import it.

export interface ExtractedLink {
  /** The anchor's href as rendered by X (usually a t.co short link). */
  href: string;
  /** The visible/expanded URL text X renders inside the anchor, without the trailing ellipsis. */
  display: string;
}

export interface ExtractedImage {
  src: string;
  alt: string | null;
  kind: 'photo' | 'video_thumbnail';
}

export interface ExtractedSection {
  author: string | null;
  text: string;
  links: ExtractedLink[];
  images: ExtractedImage[];
  cashtags: string[];
}

export interface QuotedSection extends ExtractedSection {
  postId: string | null;
}

export interface ExtractedPost extends ExtractedSection {
  postId: string;
  url: string;
  quoted: QuotedSection | null;
}

export type ExtractResult =
  | { ok: true; post: ExtractedPost }
  | { ok: false; reason: 'not_status_page' | 'post_not_found' | 'url_mismatch'; message: string };

export interface LookupRequest {
  post: ExtractedPost;
}

export type EvidenceKind =
  | 'explicit_address'
  | 'token_link'
  | 'linked_post'
  | 'same_artwork'
  | 'similar_artwork'
  | 'ticker_text';

export type EvidenceScope = 'post' | 'quoted';
export type Tier = 'strong' | 'moderate' | 'weak';

export interface Evidence {
  kind: EvidenceKind;
  scope: EvidenceScope;
  tier: Tier;
  /** One-line human explanation, e.g. "Address appears in this post." */
  label: string;
  detail?: string;
  /** Hamming distance for similar artwork (0-64). */
  distance?: number;
  imageIndex?: number;
  artworkSource?: string;
  url?: string;
}

export interface MarketContext {
  pairAddress: string;
  pairUrl: string;
  dexId: string;
  quoteSymbol: string | null;
  priceUsd: number | null;
  liquidityUsd: number | null;
  fdv: number | null;
  pairCreatedAt: string | null;
  fetchedAt: string;
}

export interface TokenLinkOut {
  kind: 'x' | 'website' | 'telegram' | 'other';
  label: string;
  url: string;
}

export interface Candidate {
  mint: string;
  program: 'spl-token' | 'token-2022' | null;
  name: string | null;
  symbol: string | null;
  /** True when this API confirmed via Solana RPC that the address is a mint. */
  verifiedMint: boolean;
  tier: Tier;
  evidence: Evidence[];
  sourceUrl: string;
  sourceLabel: string;
  market: MarketContext | null;
  artworkThumb: string | null;
  indexed: boolean;
  /** Enrichment (Helius DAS + on-chain mint account). */
  description: string | null;
  links: TokenLinkOut[];
  mintAuthority: 'renounced' | 'active' | null;
  freezeAuthority: 'renounced' | 'active' | null;
  supply: number | null;
  priceUsd: number | null;
}

export type AddressClass =
  | 'mint'
  | 'wallet'
  | 'pool'
  | 'token_account'
  | 'program'
  | 'other_account'
  | 'not_found'
  | 'invalid'
  | 'not_solana'
  | 'unverified';

export interface AddressFinding {
  address: string;
  scope: EvidenceScope;
  origin: 'text' | 'link';
  classification: AddressClass;
  message: string;
  program?: 'spl-token' | 'token-2022';
  resolvedMint?: string;
  linkUrl?: string;
}

export type ProviderName = 'solana_rpc' | 'dexscreener' | 'post_images' | 'link_resolver' | 'token_metadata' | 'launch_watcher';
export interface ProviderStatus {
  provider: ProviderName;
  state: 'ok' | 'degraded' | 'unavailable' | 'not_needed';
  message: string;
}

export interface PostImageReport {
  index: number;
  scope: EvidenceScope;
  state: 'hashed' | 'low_detail' | 'failed' | 'skipped';
  message: string;
  thumb: string | null;
}

export interface Coverage {
  tokens: number;
  tokensWithArtwork: number;
  artworks: number;
  artworkSources: Record<string, number>;
  oldestRefresh: string | null;
  newestRefresh: string | null;
  lastIndexRun: string | null;
}

export type Verdict = 'match' | 'conflict' | 'ambiguous' | 'no_reliable_match' | 'incomplete';

export interface LookupResult {
  postId: string;
  status: 'complete' | 'partial';
  verdict: Verdict;
  headline: string;
  candidates: Candidate[];
  /** Ticker-only leads. Never presented as a match. */
  weakLeads: Candidate[];
  addresses: AddressFinding[];
  conflicts: string[];
  images: PostImageReport[];
  providers: ProviderStatus[];
  coverage: Coverage;
  notes: string[];
  /** Live search beyond the index for related tokens. */
  discovery: { ran: boolean; queries: string[]; checked: number; found: number; added: number } | null;
  elapsedMs: number;
  generatedAt: string;
}

export const NO_RELIABLE_MATCH = 'No reliable match in the current index.';
export const ADDRESS_IN_POST = 'Address appears in this post.';
export const ADDRESS_IN_QUOTE = 'Address appears in the quoted post, not the post itself.';
