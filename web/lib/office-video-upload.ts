/**
 * Sends a video from the browser straight to Cloudflare Stream, over the tus
 * link the backend handed out (2026-12-15: the office replaces a room's video).
 *
 * The file never passes through our servers, as a phone's walkthrough does not.
 * Chunks of 10 MiB: Cloudflare asks for at least 5 MiB and a multiple of 256 KiB
 * for every chunk but the last. Only what Cloudflare confirms counts as sent.
 */

export const OFFICE_VIDEO_ACCEPT = 'video/mp4,video/quicktime,.mp4,.mov';
const CHUNK_BYTES = 10 * 1024 * 1024;
const TUS_VERSION = '1.0.0';
const MAX_BYTES = 2_000_000_000;
const ATTEMPTS = 3;

/** What is wrong with a file before anything is sent, or null. */
export function officeVideoProblem(file: File, maxSeconds: number, durationSeconds?: number | null) {
  if (!['video/mp4', 'video/quicktime'].includes(file.type)) return 'Choose an MP4 or MOV video.';
  if (file.size > MAX_BYTES) return 'That video is larger than 2 GB.';
  if (durationSeconds != null && durationSeconds > maxSeconds)
    return `That video is longer than ${Math.round(maxSeconds / 60)} minutes.`;
  return null;
}

/** How long a video file runs, read from its own header by the browser; null if it cannot tell. */
export function videoDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    const done = (value: number | null) => {
      URL.revokeObjectURL(url);
      resolve(value);
    };
    video.preload = 'metadata';
    video.onloadedmetadata = () => done(Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null);
    video.onerror = () => done(null);
    video.src = url;
  });
}

async function serverOffset(uploadUrl: string, signal?: AbortSignal) {
  const response = await fetch(uploadUrl, { method: 'HEAD', headers: { 'Tus-Resumable': TUS_VERSION }, signal });
  if (!response.ok) throw new Error('The upload link is no longer valid. Start the replacement again.');
  const offset = Number(response.headers.get('upload-offset'));
  return Number.isFinite(offset) ? offset : 0;
}

export async function sendVideo(
  uploadUrl: string,
  file: File,
  onProgress: (sentBytes: number) => void,
  signal?: AbortSignal,
) {
  let offset = 0;
  let failures = 0;
  while (offset < file.size) {
    if (signal?.aborted) throw new DOMException('Upload stopped.', 'AbortError');
    const chunk = file.slice(offset, Math.min(offset + CHUNK_BYTES, file.size));
    let response: Response;
    try {
      response = await fetch(uploadUrl, {
        method: 'PATCH',
        headers: {
          'Tus-Resumable': TUS_VERSION,
          'Upload-Offset': String(offset),
          'Content-Type': 'application/offset+octet-stream',
        },
        body: chunk,
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (++failures >= ATTEMPTS) throw new Error('The connection to the video service was lost. Try again.');
      offset = await serverOffset(uploadUrl, signal);
      continue;
    }
    if (response.status === 409 || response.status === 460) {
      // Cloudflare is somewhere else: carry on from where it says.
      offset = await serverOffset(uploadUrl, signal);
      continue;
    }
    if (response.status === 403 || response.status === 404 || response.status === 410)
      throw new Error('The upload link expired before the video was sent. Start the replacement again.');
    if (!response.ok) {
      if (response.status < 500 || ++failures >= ATTEMPTS)
        throw new Error(`The video service refused the upload (${response.status}).`);
      offset = await serverOffset(uploadUrl, signal);
      continue;
    }
    failures = 0;
    const confirmed = Number(response.headers.get('upload-offset'));
    offset = Number.isFinite(confirmed) && confirmed > offset ? confirmed : offset + chunk.size;
    onProgress(Math.min(offset, file.size));
  }
}
