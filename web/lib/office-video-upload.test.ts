import { afterEach, describe, expect, it, vi } from 'vitest';

import { officeVideoProblem, sendVideo } from './office-video-upload';

/** The office's replacement video, sent from the browser to Cloudflare over tus (2026-12-15). */

const MIB = 1024 * 1024;
const fileOf = (bytes: number) => new File([new Uint8Array(bytes)], 'kitchen.mp4', { type: 'video/mp4' });
const answer = (status: number, offset?: number) =>
  new Response(null, { status, headers: offset == null ? {} : { 'Upload-Offset': String(offset) } });

afterEach(() => vi.unstubAllGlobals());

describe('sending a video over tus', () => {
  it('sends 10 MiB chunks from the offset Cloudflare confirms', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(answer(204, 10 * MIB)).mockResolvedValueOnce(answer(204, 12 * MIB));
    vi.stubGlobal('fetch', fetch);
    const progress = vi.fn();

    await sendVideo('https://upload.example/tus/1', fileOf(12 * MIB), progress);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][1].headers).toMatchObject({ 'Upload-Offset': '0', 'Tus-Resumable': '1.0.0' });
    expect((fetch.mock.calls[0][1].body as Blob).size).toBe(10 * MIB);
    expect(fetch.mock.calls[1][1].headers).toMatchObject({ 'Upload-Offset': String(10 * MIB) });
    expect((fetch.mock.calls[1][1].body as Blob).size).toBe(2 * MIB);
    expect(progress).toHaveBeenLastCalledWith(12 * MIB);
  });

  it('carries on from where Cloudflare says when it disagrees', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(answer(409))
      .mockResolvedValueOnce(answer(200, 1 * MIB)) // HEAD
      .mockResolvedValueOnce(answer(204, 2 * MIB));
    vi.stubGlobal('fetch', fetch);

    await sendVideo('https://upload.example/tus/1', fileOf(2 * MIB), vi.fn());

    expect(fetch.mock.calls[1][1].method).toBe('HEAD');
    expect(fetch.mock.calls[2][1].headers).toMatchObject({ 'Upload-Offset': String(1 * MIB) });
  });

  it('says the link expired rather than trying again', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(404)));
    await expect(sendVideo('https://upload.example/tus/1', fileOf(MIB), vi.fn())).rejects.toThrow(/expired/);
  });
});

describe('a file the office chose', () => {
  it('must be an MP4 or MOV within the size and length a room allows', () => {
    expect(officeVideoProblem(fileOf(10), 1800, 60)).toBeNull();
    expect(officeVideoProblem(new File(['x'], 'a.webm', { type: 'video/webm' }), 1800)).toMatch(/MP4 or MOV/);
    expect(officeVideoProblem(fileOf(10), 1800, 1801)).toMatch(/30 minutes/);
  });
});
