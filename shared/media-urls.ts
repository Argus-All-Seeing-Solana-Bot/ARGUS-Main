export function gatewayUrl(uri: string): string {
  if (uri.startsWith('ipfs://')) return `https://ipfs.io/ipfs/${uri.slice(7).replace(/^ipfs\//, '')}`;
  if (uri.startsWith('ar://')) return `https://arweave.net/${uri.slice(5)}`;
  return uri;
}

export function ipfsPath(url: URL): string | null {
  const direct = url.pathname.match(/^\/ipfs\/(.+)$/)?.[1];
  if (direct) return direct;
  const subdomain = url.hostname.match(/^([a-z0-9]{46,})\.ipfs\./i)?.[1];
  return subdomain ? `${subdomain}${url.pathname === '/' ? '' : url.pathname}` : null;
}
