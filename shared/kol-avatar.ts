const DATA_PREFIX = 'data:image/webp;base64,';
const MAX_DATA_LENGTH = 8192;
const MAX_DIMENSION = 256;

function isThumbnail(width: number, height: number) {
  return width >= 1 && height >= 1 && width <= MAX_DIMENSION && height <= MAX_DIMENSION;
}

function isImageChunk(tag: string, start: number, length: number, data: DataView) {
  if (tag === 'VP8 ') {
    if (
      length < 10 ||
      data.getUint8(start) & 1 ||
      data.getUint8(start + 3) !== 0x9d ||
      data.getUint8(start + 4) !== 1 ||
      data.getUint8(start + 5) !== 0x2a
    )
      return false;
    return isThumbnail(data.getUint16(start + 6, true) & 0x3fff, data.getUint16(start + 8, true) & 0x3fff);
  }
  if (length < 5 || data.getUint8(start) !== 0x2f) return false;
  const packed = data.getUint32(start + 1, true);
  return packed >>> 29 === 0 && isThumbnail((packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1);
}

function isWebpThumbnail(bytes: Uint8Array) {
  if (bytes.length < 20) return false;
  const tagAt = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (tagAt(0) !== 'RIFF' || tagAt(8) !== 'WEBP') return false;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.getUint32(4, true) !== bytes.length - 8) return false;
  let image = false;
  let offset = 12;
  const u24 = (start: number) => data.getUint16(start, true) | (data.getUint8(start + 2) << 16);
  while (offset + 8 <= bytes.length) {
    const tag = tagAt(offset);
    const size = data.getUint32(offset + 4, true);
    const start = offset + 8;
    const next = start + size + (size % 2);
    if (next > bytes.length || tag === 'ANIM' || tag === 'ANMF') return false;
    if (tag === 'VP8X') {
      if (
        offset !== 12 ||
        size !== 10 ||
        data.getUint8(start) & 2 ||
        !isThumbnail(u24(start + 4) + 1, u24(start + 7) + 1)
      )
        return false;
    }
    if (tag === 'VP8 ' || tag === 'VP8L') {
      if (image || !isImageChunk(tag, start, size, data)) return false;
      image = true;
    }
    offset = next;
  }
  return image && offset === bytes.length;
}

export function decodeAvatar(value: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof value !== 'string' || value.length > MAX_DATA_LENGTH || !value.startsWith(DATA_PREFIX)) return null;
  const encoded = value.slice(DATA_PREFIX.length);
  let binary: string;
  try {
    binary = atob(encoded);
  } catch {
    return null;
  }
  if (btoa(binary) !== encoded) return null;
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return isWebpThumbnail(bytes) ? bytes : null;
}

export function encodeAvatar(bytes: Uint8Array): string | null {
  if (DATA_PREFIX.length + Math.ceil(bytes.length / 3) * 4 > MAX_DATA_LENGTH || !isWebpThumbnail(bytes)) return null;
  return `${DATA_PREFIX}${btoa(String.fromCharCode(...bytes))}`;
}
