/** @vitest-environment node */
import { describe, expect, it } from 'vitest';

import { dataUriImageSize, fitPhoto, imageSize } from './photo-size';

/** A JPEG's header, up to its frame: SOI, an optional Exif block, then SOF0. */
function jpegHeader(width: number, height: number, orientation?: number, little = false) {
  const parts: number[] = [0xff, 0xd8];
  // A JFIF block first, as cameras and ffmpeg write one.
  parts.push(0xff, 0xe0, 0x00, 0x10, ...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0);
  if (orientation) {
    const u16 = (value: number) =>
      little ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff];
    const u32 = (value: number) =>
      little
        ? [...u16(value & 0xffff), ...u16(value >>> 16)]
        : [...u16(value >>> 16), ...u16(value & 0xffff)];
    const tiff = [
      ...(little ? [0x49, 0x49] : [0x4d, 0x4d]),
      ...u16(42),
      ...u32(8),
      ...u16(2),
      // An unrelated tag first, so the reader has to walk the directory.
      ...u16(0x010f),
      ...u16(2),
      ...u32(4),
      ...u32(0),
      ...u16(0x0112),
      ...u16(3),
      ...u32(1),
      ...u16(orientation),
      0,
      0,
      ...u32(0),
    ];
    const body = [...Buffer.from('Exif\0\0'), ...tiff];
    parts.push(0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body);
  }
  parts.push(0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 3);
  parts.push(...new Array(9).fill(0));
  return Uint8Array.from(parts);
}

describe('the size a photograph is drawn at', () => {
  it('reads a JPEG’s frame', () => {
    expect(imageSize(jpegHeader(1000, 750))).toEqual({ width: 1000, height: 750 });
  });

  it('turns it a quarter when its Exif says the camera was upright, as the PDF draws it', () => {
    expect(imageSize(jpegHeader(4032, 3024, 6))).toEqual({ width: 3024, height: 4032 });
    expect(imageSize(jpegHeader(4032, 3024, 8, true))).toEqual({ width: 3024, height: 4032 });
    expect(imageSize(jpegHeader(4032, 3024, 3))).toEqual({ width: 4032, height: 3024 });
  });

  it('reads a PNG’s header', () => {
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(png.buffer).setUint32(16, 90);
    new DataView(png.buffer).setUint32(20, 160);
    expect(imageSize(png)).toEqual({ width: 90, height: 160 });
  });

  it('reads it from a data URI, and gives up on anything else', () => {
    const uri = `data:image/jpeg;base64,${Buffer.from(jpegHeader(720, 1280)).toString('base64')}`;
    expect(dataUriImageSize(uri)).toEqual({ width: 720, height: 1280 });
    expect(dataUriImageSize('data:image/jpeg;base64,')).toBeNull();
    expect(imageSize(Buffer.from('GIF89a........'))).toBeNull();
  });
});

describe('fitting a photograph in its box', () => {
  it('shows an upright phone shot whole, as tall as the box, never cut or stretched', () => {
    const fitted = fitPhoto({ width: 720, height: 1280 }, 160, 213);
    expect(fitted.height).toBe(213);
    expect(fitted.width).toBeCloseTo((213 * 720) / 1280);
    expect(fitted.width / fitted.height).toBeCloseTo(720 / 1280);
  });

  it('shows a landscape shot whole, as wide as the box', () => {
    expect(fitPhoto({ width: 1000, height: 750 }, 160, 213)).toEqual({ width: 160, height: 120 });
  });

  it('gives a photograph it cannot measure the box’s width at 4:3', () => {
    expect(fitPhoto(null, 160, 213)).toEqual({ width: 160, height: 120 });
  });
});
