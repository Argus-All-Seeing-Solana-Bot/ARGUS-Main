export const IMAGE_CONTAINER_PORT = 8080;
export const IMAGE_CONTAINER_ORIGIN = 'http://argus-image';
export const IMAGE_TYPE = 'application/octet-stream';
export const MAX_IMAGE_PIXELS_HEADER = 'x-argus-max-pixels';
export const IMAGE_CROPS_HEADER = 'x-argus-image-crops';
export const CONTAINER_MAX_IMAGE_PIXELS = 40_000_000;
export const CONTAINER_MAX_IMAGE_RESPONSE = 64_000;

const MAX_IMAGE_BYTES: Readonly<Record<ImageOperation, number>> = {
  hash: 8_000_000,
  thumbnail: 8_000_000,
  avatar: 500_000,
};

export type ImageOperation = 'hash' | 'thumbnail' | 'avatar';

export function imageOperation(path: string): ImageOperation | null {
  const name = path.slice(4);
  return path.startsWith('/v1/') && (name === 'hash' || name === 'thumbnail' || name === 'avatar') ? name : null;
}

export function imageByteLimit(operation: ImageOperation): number {
  return MAX_IMAGE_BYTES[operation];
}
