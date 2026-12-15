/**
 * Test helpers for the report PDFs' photographs: a real PNG of a chosen size,
 * and the size each photograph ends up drawn at in a rendered PDF.
 */
import { crc32, deflateSync } from 'node:zlib';

/** A plain grey PNG of the given size: real pixels, for @react-pdf to decode. */
export function png(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8); // 8-bit greyscale
  const rows = Buffer.alloc((width + 1) * height, 0x80);
  for (let row = 0; row < height; row += 1) rows[row * (width + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The width and height, in points, each photograph is drawn at, in page order. */
export async function drawnImageSizes(pdf: Buffer) {
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await getDocument({ data: new Uint8Array(pdf) }).promise;
  const sizes: Array<{ width: number; height: number }> = [];
  for (let number = 1; number <= document.numPages; number += 1) {
    const { fnArray, argsArray } = await (await document.getPage(number)).getOperatorList();
    fnArray.forEach((fn, index) => {
      if (fn !== OPS.paintImageXObject) return;
      // The matrix set just before the image scales its unit square to its size.
      for (let back = index - 1; back >= 0; back -= 1)
        if (fnArray[back] === OPS.transform) {
          const [a, , , d] = argsArray[back] as number[];
          sizes.push({ width: Math.abs(a!), height: Math.abs(d!) });
          return;
        }
    });
  }
  return sizes;
}

/** Serves each photo request its PNG by id; everything else, @react-pdf's wasm included, passes. */
export function photoFetch(shots: Record<string, Buffer>, realFetch: typeof fetch) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const id = /photos\/([^?]+)/.exec(url)?.[1];
    if (!id || !shots[id]) return realFetch(input, init);
    return new Response(new Uint8Array(shots[id]), { status: 200, headers: { 'content-type': 'image/png' } });
  };
}
