/**
 * How big a photograph prints in the report PDF: the whole of it, in its own
 * shape, as large as its box allows.
 *
 * The PDF cropped every photograph to a fixed 4:3 landscape box, so a phone's
 * upright shots lost their top and bottom -- the door's frame, the ceiling,
 * the floor -- while the online report showed them whole (the office,
 * 2026-12-16: "make sure we see the full height and width of the photo in the
 * box fitted but not stretched").
 *
 * The size is read from the image's own header, as @react-pdf reads it: a
 * JPEG's frame, turned by its EXIF orientation, or a PNG's IHDR.
 */

export interface PhotoSize {
  width: number;
  height: number;
}

/**
 * Enough of a data URI to reach the JPEG frame header behind a camera's EXIF
 * block (at most 64 KB) without decoding every photograph whole. A multiple
 * of 4, so it ends on a whole base64 group.
 */
const SIZE_PREFIX_CHARS = 128 * 1024;

/** Each photograph's pixel size, keyed by photo id: null where unreadable. */
export function readPhotoSizes(images: Map<string, string>) {
  const sizes = new Map<string, PhotoSize | null>();
  for (const [id, src] of images)
    sizes.set(id, dataUriImageSize(src.slice(0, src.indexOf(',') + 1 + SIZE_PREFIX_CHARS)));
  return sizes;
}

/** Pixel size of a JPEG or PNG given as a data URI, or null when unreadable. */
export function dataUriImageSize(src: string): PhotoSize | null {
  const comma = src.indexOf(',');
  if (!src.startsWith('data:') || comma < 0 || !src.slice(0, comma).endsWith(';base64'))
    return null;
  return imageSize(Buffer.from(src.slice(comma + 1), 'base64'));
}

/** Pixel size of JPEG or PNG bytes, as drawn upright, or null when unreadable. */
export function imageSize(bytes: Uint8Array): PhotoSize | null {
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return positive(view.getUint32(16), view.getUint32(20));
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return jpegSize(bytes);
  return null;
}

/** Start-of-frame markers: SOF0-SOF15 less DHT (C4), JPG (C8) and DAC (CC). */
const FRAME_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function jpegSize(bytes: Uint8Array): PhotoSize | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let orientation = 1;
  let pos = 2;
  while (pos + 4 <= bytes.length) {
    if (bytes[pos] !== 0xff) {
      pos += 1;
      continue;
    }
    const marker = bytes[pos + 1]!;
    // Fill bytes, and markers that stand alone without a length.
    if (marker === 0xff || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      pos += marker === 0xff ? 1 : 2;
      continue;
    }
    if (marker === 0xda) return null; // Scan data reached with no frame header.
    const length = view.getUint16(pos + 2);
    if (marker === 0xe1)
      orientation = exifOrientation(bytes, view, pos + 4, length - 2) ?? orientation;
    if (FRAME_MARKERS.has(marker)) {
      if (pos + 9 > bytes.length) return null;
      const height = view.getUint16(pos + 5);
      const width = view.getUint16(pos + 7);
      // Orientations 5-8 turn the picture a quarter, as @react-pdf draws it.
      return orientation > 4 ? positive(height, width) : positive(width, height);
    }
    pos += 2 + length;
  }
  return null;
}

/** The Orientation tag (0x0112) of an APP1 Exif segment, if it has one. */
function exifOrientation(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  length: number,
): number | null {
  const end = Math.min(bytes.length, start + length);
  if (start + 14 > end) return null;
  const header = String.fromCharCode(...bytes.subarray(start, start + 6));
  if (header !== 'Exif\0\0') return null;
  const tiff = start + 6;
  const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
  if (!little && !(bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d)) return null;
  const read16 = (at: number) => view.getUint16(at, little);
  if (read16(tiff + 2) !== 42) return null;
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > end) return null;
  const entries = read16(ifd);
  for (let index = 0; index < entries; index += 1) {
    const entry = ifd + 2 + index * 12;
    if (entry + 12 > end) return null;
    if (read16(entry) === 0x0112) {
      const value = read16(entry + 8);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

function positive(width: number, height: number): PhotoSize | null {
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * The largest size with the photograph's own proportions that fits the box --
 * never cropped, never stretched. A photograph whose size cannot be read gets
 * the box's width at 4:3, and the PDF draws it contained in that.
 */
export function fitPhoto(size: PhotoSize | null, maxWidth: number, maxHeight: number): PhotoSize {
  if (!size) return { width: maxWidth, height: Math.min(maxHeight, (maxWidth * 3) / 4) };
  const scale = Math.min(maxWidth / size.width, maxHeight / size.height);
  return { width: size.width * scale, height: size.height * scale };
}
