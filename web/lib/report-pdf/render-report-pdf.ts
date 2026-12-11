import { buildReportView } from '@texasrenters/shared';
import type { PublicInspectionReport, PublicReportPhoto } from '@texasrenters/shared';

import { inspectionFileLabel, reportPdfFileName } from './file-name';
import { ReportDocument } from './report-document';
import type { ReportImages } from './report-document';

/**
 * Width requested for embedded photos. The backend caches this variant, so the
 * expensive re-encode happens once per photo rather than once per download.
 */
const PHOTO_WIDTH = 1000;
/**
 * The most photographs one PDF embeds: a ceiling on the work a single download
 * can ask of this server, set well above what a report carries. A 22-area
 * move-in printed 248 on its shared link (2026-11-19).
 *
 * It was 60, taken from the front of a list that runs room by room. A 13-room
 * move-in with 122 photographs printed its first five rooms and most of a
 * sixth, then both bathrooms, the gameroom, the hallway, the garage and the
 * yards with none -- and nothing on the PDF said so (the office, 2026-12-09).
 */
export const MAX_EMBEDDED_PHOTOS = 400;
const PHOTO_CONCURRENCY = 6;

export interface RenderOptions {
  /** Absolute origin of the backend, used to resolve each photo's contentPath. */
  apiOrigin: string;
  signal?: AbortSignal;
}

/**
 * The photographs a PDF embeds: every one, up to the ceiling.
 *
 * Past it the rooms take turns, a photograph each, so the ceiling thins every
 * room alike and never leaves the last ones bare. Each room keeps its first --
 * its overviews -- and the report's order is kept.
 */
export function photosToEmbed(
  photos: PublicReportPhoto[],
  limit = MAX_EMBEDDED_PHOTOS,
): PublicReportPhoto[] {
  if (photos.length <= limit) return photos;
  const rooms = new Map<string, PublicReportPhoto[]>();
  for (const photo of photos) {
    const list = rooms.get(photo.roomId);
    if (list) list.push(photo);
    else rooms.set(photo.roomId, [photo]);
  }
  const longest = Math.max(...[...rooms.values()].map((list) => list.length));
  const kept = new Set<PublicReportPhoto>();
  for (let turn = 0; turn < longest && kept.size < limit; turn += 1)
    for (const list of rooms.values()) {
      const photo = list[turn];
      if (photo && kept.size < limit) kept.add(photo);
    }
  return photos.filter((photo) => kept.has(photo));
}

/**
 * Fetches the report's photos as data URIs. A photo that cannot be retrieved is
 * omitted rather than failing the download — a report missing one image is far
 * more useful to a homeowner than no report at all. The document says how many
 * it could not print.
 */
async function loadImages(
  report: PublicInspectionReport,
  options: RenderOptions,
): Promise<ReportImages> {
  const images: ReportImages = new Map();
  // A copy: the workers below empty it.
  const queue = [...photosToEmbed(report.photos ?? [])];
  if (!queue.length) return images;
  const origin = options.apiOrigin.replace(/\/$/, '');

  const workers = Array.from({ length: Math.min(PHOTO_CONCURRENCY, queue.length) }, async () => {
    for (let photo = queue.shift(); photo; photo = queue.shift()) {
      try {
        const response = await fetch(`${origin}${photo.contentPath}?w=${PHOTO_WIDTH}`, {
          signal: options.signal,
        });
        if (!response.ok) continue;
        const bytes = Buffer.from(await response.arrayBuffer());
        const mime = response.headers.get('content-type') ?? 'image/jpeg';
        images.set(photo.id, `data:${mime};base64,${bytes.toString('base64')}`);
      } catch {
        // Omit this photo; the document renders without it.
      }
    }
  });
  await Promise.all(workers);
  return images;
}

/**
 * Renders a report payload to PDF bytes. The payload is whatever the caller was
 * already entitled to see, so this adds nothing a share token did not expose.
 */
export async function renderReportPdf(
  report: PublicInspectionReport,
  options: RenderOptions,
): Promise<Buffer> {
  const view = buildReportView(report);
  const images = await loadImages(report, options);
  const { renderToBuffer } = await import('@react-pdf/renderer');
  // Invoked directly rather than through createElement: renderToBuffer wants
  // the <Document> element itself, not a wrapper component around it.
  return Buffer.from(await renderToBuffer(ReportDocument({ view, images })));
}

/** `318 Notional Harbor Ln_Occupied Inspection.pdf` */
export function reportFileName(report: PublicInspectionReport) {
  const label = inspectionFileLabel(report.inspection.type);
  // Its own name, so the office's two downloads of one move-in never overwrite
  // each other and the one that is not an owner's says so in the folder.
  return reportPdfFileName(report.property, report.variant === 'NEEDS_REVIEW' ? `${label} - Needs Review` : label);
}
