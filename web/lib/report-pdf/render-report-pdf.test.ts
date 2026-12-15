/**
 * @vitest-environment node
 *
 * Must be node, not the project's default jsdom. Under jsdom, @react-pdf
 * resolves to its browser build, which pushes image bytes through a text
 * decoder — every embedded photo comes out corrupt while the PDF still looks
 * structurally valid. The route handler runs on the Node runtime, so this is
 * also the environment the code actually ships in.
 */
import { crc32, deflateSync } from 'node:zlib';

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { MAX_EMBEDDED_PHOTOS, photosToEmbed, renderReportPdf, reportFileName } from './render-report-pdf';
import { REPORT_TYPE, buildReportView } from '@texasrenters/shared';
import type { PublicInspectionReport } from '@texasrenters/shared';

const REPORT: PublicInspectionReport = {
  brand: {
    name: 'TexasRenters.com',
    addressLine1: '5225 Katy Fwy, Suite 545',
    addressLine2: 'Houston, TX 77007',
    phone: '281-407-3815',
    email: 'reports@texasrenters.com',
  },
  property: {
    name: 'Notional',
    addressLine1: '318 Notional Harbor Ln',
    unitName: null,
    city: 'League City',
    state: 'TX',
    postalCode: '77573',
  },
  inspection: {
    type: 'OCCUPIED',
    status: 'COMPLETED',
    scheduledAt: '2026-07-23T16:00:00.000Z',
    completedAt: '2026-07-23T18:00:00.000Z',
    inspector: 'Lovely Mae / Beatriz',
    templateLabel: 'Routine Inspection',
  },
  rooms: [
    {
      id: 'area-1',
      name: 'Kitchen',
      floorName: 'Ground Floor',
      completionStatus: 'COMPLETED',
      skipReason: null,
      completedAt: '2026-07-23T17:00:00.000Z',
      // Deliberately mixed: a fully scored row, a partial one, and a comment.
      // The partial row is what proves an unassessed axis prints blank rather
      // than as "N", which would claim a defect nobody observed.
      checklist: [
        {
          id: 'item-1',
          label: 'Doors and locks',
          isClean: false,
          isUndamaged: false,
          isWorking: true,
          comment: 'scratches on door need to be painted',
        },
        {
          id: 'item-2',
          label: 'Smoke alarms',
          isClean: true,
          isUndamaged: null,
          isWorking: null,
          comment: null,
        },
      ],
    },
    {
      id: 'area-2',
      name: 'Garage',
      floorName: null,
      completionStatus: 'SKIPPED',
      skipReason: 'Tenant vehicle blocking access',
      completedAt: null,
      // A skipped room was never assessed.
      checklist: [],
    },
  ],
  findings: [
    {
      id: 'finding-1',
      roomId: 'area-1',
      roomName: 'Kitchen',
      title: 'Countertop burn mark',
      description: 'A new burn mark beside the stove, roughly four inches across.',
      category: 'DAMAGE',
      severity: 'HIGH',
      comparisonResult: 'POSSIBLE_NEW_DAMAGE',
      baselineCondition: 'No damage documented at move-in.',
    },
  ],
  photos: [
    {
      id: 'photo-1',
      roomId: 'area-1',
      label: 'Countertop',
      notes: null,
      capturedAt: '2026-07-23T16:12:17.000Z',
      width: 1600,
      height: 1200,
      contentPath: '/api/v1/reports/tok/photos/photo-1',
    },
  ],
  generatedAt: '2026-07-28T00:00:00.000Z',
};

// A 1x1 JPEG — enough for @react-pdf to decode and embed a real image.
const JPEG = Uint8Array.from(
  Buffer.from(
    '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a' +
      'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAA' +
      'AAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
    'base64',
  ),
);

/**
 * Intercepts only report photo requests. Everything else must pass through:
 * @react-pdf's layout engine loads its own WebAssembly via fetch, and a blanket
 * stub feeds it a JPEG instead of the wasm module.
 */
function mockPhotoFetch(handler?: () => Response) {
  const realFetch = globalThis.fetch;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (!url.includes('/api/v1/reports/')) return realFetch(input, init);
    return handler
      ? handler()
      : new Response(JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Counts intact JPEG start-of-image markers in the output. A PDF can declare
 * DCTDecode image objects whose bytes were corrupted in transit and still parse
 * as a valid document, so checking the %PDF- header alone proves nothing about
 * whether the photos survived.
 */
function embeddedJpegCount(pdf: Buffer) {
  const marker = Buffer.from([0xff, 0xd8, 0xff]);
  let count = 0;
  let index = 0;
  while ((index = pdf.indexOf(marker, index)) !== -1) {
    count += 1;
    index += 3;
  }
  return count;
}

describe('inspection report PDF', () => {
  it('renders a real PDF and requests bounded-width photos', async () => {
    const fetchMock = mockPhotoFetch();

    const pdf = await renderReportPdf(REPORT, { apiOrigin: 'http://localhost:3000/' });

    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(1000);
    // The photo must survive embedding, not merely be declared.
    expect(embeddedJpegCount(pdf)).toBe(1);
    // Originals are multi-megabyte phone photos; the report must never ask for them.
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:3000/api/v1/reports/tok/photos/photo-1?w=1000',
      expect.anything(),
    );
  }, 30_000);

  it('still produces a report when a photo cannot be fetched', async () => {
    mockPhotoFetch(() => new Response('nope', { status: 404 }));

    const pdf = await renderReportPdf(REPORT, { apiOrigin: 'http://localhost:3000' });

    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  }, 30_000);

  it('renders a report that has no photos at all', async () => {
    const fetchMock = mockPhotoFetch();

    const pdf = await renderReportPdf({ ...REPORT, photos: [] }, { apiOrigin: 'http://x' });

    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(fetchMock).not.toHaveBeenCalled();
  }, 30_000);

  it("heads the report with the office's template name and inspector", () => {
    // "Routine Inspection", not "Occupied inspection": the line names the form
    // the inspector worked from, which is the organisation's vocabulary and is
    // deployment-overridable.
    const view = buildReportView(REPORT);

    expect(view.templateLabel).toBe('Routine Inspection');
    expect(view.inspectorLabel).toBe('Lovely Mae / Beatriz');
  });

  it('falls back to the enum label when the deployment names no template', () => {
    // A report must never be headed by a blank.
    const view = buildReportView({
      ...REPORT,
      inspection: { ...REPORT.inspection, templateLabel: null, inspector: null },
    });

    expect(view.templateLabel).toBe('Occupied inspection');
    // Empty, so the renderer omits the line rather than printing "Inspector:"
    // over nothing.
    expect(view.inspectorLabel).toBe('');
  });

  it('carries only the closing notes that were actually written', () => {
    // Three headings over three blanks says less than nothing, so the view
    // model filters rather than leaving the renderers to guess.
    const view = buildReportView({
      ...REPORT,
      closing: {
        nextInspectionAlert: null,
        maintenanceComments: '  carpet needs replacing  ',
        generalComments: '   ',
      },
    });

    expect(view.closingNotes).toEqual([
      { label: 'Maintenance comments', body: 'carpet needs replacing' },
    ]);
  });

  it('has no closing block when the reviewer wrote nothing', () => {
    const view = buildReportView({ ...REPORT, closing: undefined });

    expect(view.closingNotes).toEqual([]);
  });

  describe('a failed axis borrows the finding that explains it', () => {
    // The office's report never prints a bare "N" — the comment column is where
    // a reader learns what was wrong. The AI already wrote it from the
    // narration and filed it under the checklist item, so this surfaces
    // existing words -- the finding's title, kept short -- rather than
    // inventing any (2026-10-07).
    const withFinding = (checklist: unknown) => ({
      ...REPORT,
      rooms: [{ ...REPORT.rooms[0]!, checklist }],
      findings: [
        {
          id: 'f-1',
          roomId: 'area-1',
          roomName: 'Kitchen',
          title: 'Door handle: grease around it',
          description: 'Grease around the handle, noted in the narration.',
          category: 'Doors and locks',
          severity: 'LOW',
          comparisonResult: 'EXISTING_CONDITION',
          baselineCondition: 'Clean at move-in.',
        },
      ],
    });

    it('fills an empty comment from the matching finding', () => {
      const view = buildReportView(
        withFinding([
          {
            id: 'i-1',
            label: 'Doors and locks',
            isClean: false,
            isUndamaged: true,
            isWorking: true,
            comment: null,
          },
        ]) as never,
      );

      expect(view.rooms[0]!.checklist[0]!.comment).toBe('Door handle: grease around it');
    });

    it('leaves a passing row alone', () => {
      // Attaching an explanation to an all-Y row would read as a defect.
      const view = buildReportView(
        withFinding([
          {
            id: 'i-1',
            label: 'Doors and locks',
            isClean: true,
            isUndamaged: true,
            isWorking: true,
            comment: null,
          },
        ]) as never,
      );

      expect(view.rooms[0]!.checklist[0]!.comment).toBe('');
    });

    it('leads with what a person wrote and keeps the finding after it', () => {
      // The person's words are never overwritten, but they no longer suppress
      // the finding either: a reviewer adding a note to one row used to delete
      // the AI's explanation of that same row from the printed report, which
      // is the one column a reader checks to learn what the N meant.
      const view = buildReportView(
        withFinding([
          {
            id: 'i-1',
            label: 'Doors and locks',
            isClean: false,
            isUndamaged: true,
            isWorking: true,
            comment: 'Handle sticks.',
          },
        ]) as never,
      );

      expect(view.rooms[0]!.checklist[0]!.comment).toBe(
        'Handle sticks. Door handle: grease around it',
      );
    });

    it('leaves the comment empty when no finding matches the item', () => {
      const view = buildReportView(
        withFinding([
          {
            id: 'i-2',
            label: 'Smoke alarms',
            isClean: false,
            isUndamaged: true,
            isWorking: true,
            comment: null,
          },
        ]) as never,
      );

      expect(view.rooms[0]!.checklist[0]!.comment).toBe('');
    });
  });

  it('names the download the way Propertyware files it: address, then the inspection', () => {
    expect(reportFileName(REPORT)).toBe('318 Notional Harbor Ln_Occupied Inspection.pdf');
  });

  it("gives a move-in's Needs review download its own name, so it never overwrites the Good one", () => {
    const moveIn = { ...REPORT, inspection: { ...REPORT.inspection, type: 'MOVE_IN' } };
    expect(reportFileName(moveIn)).toBe('318 Notional Harbor Ln_Move In Inspection.pdf');
    expect(reportFileName({ ...moveIn, variant: 'NEEDS_REVIEW' })).toBe(
      '318 Notional Harbor Ln_Move In Inspection - Needs Review.pdf',
    );
  });

  it("prints who a Needs review report is for, on its first page", async () => {
    mockPhotoFetch();
    const pdf = await renderReportPdf(
      { ...REPORT, variant: 'NEEDS_REVIEW', roomsWalked: 9, inspection: { ...REPORT.inspection, type: 'MOVE_IN' } },
      { apiOrigin: 'http://api.test' },
    );
    const [first] = await pageTexts(pdf);
    const text = first.join(' ');
    // The cover's labels are letter-spaced, and read back a letter at a time.
    expect(text.replace(/\s+/g, '')).toContain('AREASTOREVIEW');
    expect(text).toContain('2 of 9');
    expect(text).toMatch(/For office review/);
  });
});

/** Every page's text, in order, as a reader of the PDF would see it. */
async function pageTexts(pdf: Buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await getDocument({ data: new Uint8Array(pdf) }).promise;
  const pages: string[][] = [];
  for (let number = 1; number <= document.numPages; number += 1) {
    const content = await (await document.getPage(number)).getTextContent();
    pages.push(content.items.map((item) => ('str' in item ? item.str : '')));
  }
  return pages;
}

/** Each piece of text with the size it is set at, in points. */
async function textSizes(pdf: Buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await getDocument({ data: new Uint8Array(pdf) }).promise;
  const sizes = new Map<string, number>();
  for (let number = 1; number <= document.numPages; number += 1) {
    const content = await (await document.getPage(number)).getTextContent();
    for (const item of content.items)
      if ('str' in item && item.str.trim())
        sizes.set(item.str.trim(), Math.round(Math.hypot(item.transform[0], item.transform[1]) * 10) / 10);
  }
  return sizes;
}

describe('the report’s type', () => {
  // The maintenance team, 2026-10-08: Arial, in the PDF too, the table at the
  // running size. The office, 2026-10-28: too big, at least 2 px smaller than
  // the 13.5 pt it was -- 1.5 pt, which is 2 px on screen.
  it('sets running text at 12 pt, headings above it and small labels below', async () => {
    mockPhotoFetch();

    const pdf = await renderReportPdf(
      {
        ...REPORT,
        rooms: [
          {
            ...REPORT.rooms[0]!,
            actions: [{ heading: 'Cleaning', items: [{ text: 'Clean the windows', details: [], itemId: 'item-1' }] }],
          },
        ],
      },
      { apiOrigin: 'http://x' },
    );

    const sizes = await textSizes(pdf);
    // A wrapped line is its own piece of text, so this finds it by a fragment.
    const sizeOf = (fragment: string) =>
      [...sizes.entries()].find(([text]) => text.includes(fragment))?.[1];
    // The condition table, comments included, all at the running size.
    expect(sizeOf('Clean the windows')).toBe(12);
    expect(sizeOf('scratches on door')).toBe(12);
    expect(sizeOf('DOORS AND LOCKS')).toBe(12);
    expect(sizeOf('Room by room')).toBeGreaterThan(12);
    expect(sizeOf('Page 1 of')).toBeLessThan(12);
    // Body, table and headings each at least 2 px (1.5 pt) under what they were.
    const before = { body: 13.5, roomByRoom: 13.5 * 1.3, room: 13.5 * 1.15 };
    expect(sizeOf('scratches on door')!).toBeLessThanOrEqual(before.body - 1.5);
    expect(sizeOf('Room by room')!).toBeLessThanOrEqual(before.roomByRoom - 1.5);
    expect(sizeOf('KITCHEN')!).toBeLessThanOrEqual(before.room - 1.5);
  }, 60_000);
});

/** Each piece of text where it is drawn: its left edge, baseline, direction and width, in points. */
async function textPlaces(pdf: Buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await getDocument({ data: new Uint8Array(pdf) }).promise;
  const places: Array<{ str: string; x: number; y: number; angle: number; width: number; page: number }> = [];
  for (let number = 1; number <= document.numPages; number += 1) {
    const content = await (await document.getPage(number)).getTextContent();
    for (const item of content.items)
      if ('str' in item && item.str.trim())
        places.push({
          str: item.str.trim(),
          x: item.transform[4],
          y: item.transform[5],
          // The direction the line runs, in degrees up from the horizontal.
          angle: (Math.atan2(item.transform[1], item.transform[0]) * 180) / Math.PI,
          width: item.width,
          page: number,
        });
  }
  return places;
}

/** A line of running text, in points. */
const LINE = REPORT_TYPE.bodyPt;

describe('the condition table, drawn as a grid', () => {
  // The maintenance team, 2026-10-08: lines on the Y and N, centred, "not
  // scattered" -- as InspectCloud's are.
  // 2026-10-09: the headings slanted "around 50 degrees", as InspectCloud's are.
  it('slants each verdict heading at 50 degrees, rising from its column, over its letter, clear of the rest', async () => {
    mockPhotoFetch();

    const pdf = await renderReportPdf(
      { ...REPORT, rooms: [{ ...REPORT.rooms[0]!, checklist: [REPORT.rooms[0]!.checklist[0]!] }] },
      { apiOrigin: 'http://x' },
    );

    const places = await textPlaces(pdf);
    const heading = (name: string) => places.find((place) => place.str === name)!;
    // Doors and locks: not clean, damaged, working -- N, N, Y.
    const letters = places.filter((place) => place.str === 'N' || place.str === 'Y');
    expect(letters.map((letter) => letter.str)).toEqual(['N', 'N', 'Y']);

    ['Clean', 'Undamaged', 'Working'].forEach((name, index) => {
      const head = heading(name);
      expect(Math.abs(head.angle - 50)).toBeLessThan(0.5);
      // It starts over its own letter -- within a column's half-width of it --
      // and above it.
      const letter = letters[index]!;
      expect(Math.abs(head.x - (letter.x + letter.width / 2))).toBeLessThan(12);
      expect(head.y).toBeGreaterThan(letter.y + LINE);
    });
    // The last one leans over the Comments heading, and passes above it.
    const working = heading('Working');
    const comments = heading('Comments');
    const rise = Math.tan((50 * Math.PI) / 180);
    expect(working.y + (comments.x - working.x) * rise).toBeGreaterThan(comments.y + LINE);
    // And the slanted names stand clear of each other: a column apart, they
    // are further apart, square to their slant, than a line of running text.
    const gap = (heading('Undamaged').x - heading('Clean').x) * Math.sin((50 * Math.PI) / 180);
    expect(gap).toBeGreaterThan(LINE * 1.2);
  }, 60_000);
});

describe('words in the condition table', () => {
  // At 13.5 pt the library split item names mid-word ("CEIL- INGS").
  it('wrap whole, never broken with a hyphen', async () => {
    mockPhotoFetch();
    const row = (id: string, label: string) => ({ id, label, isClean: true, isUndamaged: true, isWorking: true, comment: null });

    const pdf = await renderReportPdf(
      {
        ...REPORT,
        rooms: [
          {
            ...REPORT.rooms[0]!,
            checklist: [row('w', 'Walls and ceilings'), row('b', 'Blinds and curtains'), row('l', 'Lights and power points')],
          },
        ],
      },
      { apiOrigin: 'http://x' },
    );

    const pieces = (await textPlaces(pdf)).map((place) => place.str);
    expect(pieces.some((piece) => /[A-Z]-$/.test(piece))).toBe(false);
    expect(pieces.join(' ')).toMatch(/CEILINGS/);
    expect(pieces.join(' ')).toMatch(/CURTAINS/);
  }, 60_000);
});

describe('a long report', () => {
  /**
   * Every report past ten pages failed to download.
   *
   * The page-number footer inherited the page's unitless line height, which
   * @react-pdf multiplied again on each relayout until its position passed
   * pdfkit's 1e21 limit: `unsupported number: -1.9064433873226668e+21`, and
   * "This page isn't working" in the browser. Shorter reports rendered, with
   * the footer pushed off every page.
   */
  it('renders past ten pages and numbers every one of them', async () => {
    mockPhotoFetch();
    const rooms = Array.from({ length: 60 }, (_, index) => ({
      ...REPORT.rooms[0]!,
      id: `area-${index}`,
      name: `Room ${index + 1}`,
    }));

    const pdf = await renderReportPdf(
      { ...REPORT, rooms, findings: [], photos: [] },
      { apiOrigin: 'http://x' },
    );

    const pages = await pageTexts(pdf);
    expect(pages.length).toBeGreaterThan(11);
    pages.forEach((text, index) => {
      expect(text).toContain(`Page ${index + 1} of ${pages.length}`);
    });
  }, 120_000);
});

/**
 * The move-in the office sent back on 2026-12-09: thirteen walked rooms and the
 * photographs each had, 122 in all, in the order a report lists them -- room by
 * room.
 */
const MOVE_IN_ROOMS: Array<[string, number]> = [
  ['Entrance', 9],
  ['Living room', 9],
  ['Kitchen', 12],
  ['Bedroom 1', 11],
  ['Bedroom 2', 11],
  ['Bedroom 3', 9],
  ['Bathroom', 10],
  ['Bathroom 1', 12],
  ['Gameroom', 6],
  ['Hallway', 6],
  ['Garage', 8],
  ['Outside Area 1', 11],
  ['Outside Area 2', 8],
];

/** Each photograph's caption names its room and its place there: `R7P3`. */
function moveInOfManyPhotographs(): PublicInspectionReport {
  return {
    ...REPORT,
    inspection: { ...REPORT.inspection, type: 'MOVE_IN', templateLabel: 'Entry Inspection' },
    rooms: MOVE_IN_ROOMS.map(([name], room) => ({
      ...REPORT.rooms[0]!,
      id: `area-${room}`,
      name,
      floorName: null,
    })),
    findings: [],
    photos: MOVE_IN_ROOMS.flatMap(([, count], room) =>
      Array.from({ length: count }, (_, shot) => ({
        ...REPORT.photos[0]!,
        id: `photo-${room}-${shot}`,
        roomId: `area-${room}`,
        label: `R${room + 1}P${shot + 1}`,
        contentPath: `/api/v1/reports/tok/photos/photo-${room}-${shot}`,
      })),
    ),
  };
}

describe('the photographs of a report with many', () => {
  // The office, 2026-12-09: "walay mga pictures ang bathrooms ug ubang areas sa
  // PDF report". The PDF embedded the first 60 photographs of a list that runs
  // room by room: five rooms and most of a sixth, and nothing for the other
  // seven. The online report showed all 122.
  it('prints every room’s, the last rooms’ as well as the first', async () => {
    const fetchMock = mockPhotoFetch();
    const report = moveInOfManyPhotographs();

    const pdf = await renderReportPdf(report, { apiOrigin: 'http://x' });

    const text = (await pageTexts(pdf)).flat();
    expect(report.photos.map((photo) => photo.label!).filter((caption) => !text.includes(caption))).toEqual([]);
    expect(text.join(' ')).not.toContain('on the online report');
    const asked = fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/v1/reports/'));
    expect(asked).toHaveLength(122);
  }, 120_000);

  it('says how many are on the online report when it could not print them all', async () => {
    mockPhotoFetch(() => new Response('nope', { status: 404 }));

    const pdf = await renderReportPdf(REPORT, { apiOrigin: 'http://x' });

    const text = (await pageTexts(pdf)).flat().join(' ').replace(/\s+/g, ' ');
    expect(text).toContain('1 more photograph is on the online report.');
  }, 60_000);

  describe('past the most one PDF embeds', () => {
    const photos = moveInOfManyPhotographs().photos;
    const perRoom = (kept: typeof photos, rooms: number) =>
      Array.from({ length: rooms }, (_, room) => kept.filter((photo) => photo.roomId === `area-${room}`).length);

    it('is not reached by the largest report sent so far, 248 photographs', () => {
      expect(MAX_EMBEDDED_PHOTOS).toBeGreaterThan(248);
      expect(photosToEmbed(photos)).toBe(photos);
    });

    it('thins every room alike, and leaves none of them bare', () => {
      const kept = photosToEmbed(photos, 60);

      // Sixty over thirteen rooms: four each, and a fifth for the first eight.
      expect(perRoom(kept, 13)).toEqual([5, 5, 5, 5, 5, 5, 5, 5, 4, 4, 4, 4, 4]);
      // In the report's order, each room keeping its first.
      expect(kept).toEqual(photos.filter((photo) => kept.includes(photo)));
      expect(kept.filter((photo) => photo.roomId === 'area-12').map((photo) => photo.label)).toEqual([
        'R13P1',
        'R13P2',
        'R13P3',
        'R13P4',
      ]);
    });

    it('gives a small room all of its own before the bigger rooms share the rest', () => {
      const three = [2, 10, 10].flatMap((count, room) =>
        Array.from({ length: count }, (_, shot) => ({
          ...REPORT.photos[0]!,
          id: `photo-${room}-${shot}`,
          roomId: `area-${room}`,
        })),
      );

      expect(perRoom(photosToEmbed(three, 12), 3)).toEqual([2, 5, 5]);
    });
  });
});

/**
 * A move-out shaped like the one the office sent back on 2026-10-30, 16 pages:
 * rooms of five to twelve items, many of them two lines long, mostly unscored,
 * with two to eight photographs each and an occasional long comment.
 */
function longMoveOut(): PublicInspectionReport {
  const base = ['Doors and locks', 'Walls and ceilings', 'Floor and coverings', 'Windows and locks', 'Lights and power points'];
  const bedroom = [...base, 'Blinds and curtains', 'Built-ins and mirrors', 'Closet', 'Smoke alarms'];
  const shape: Array<[string, string[], number]> = [
    ['Entrance', [...base, 'Entry closet'], 3],
    ['Living Room', [...base, 'Blinds and curtains', 'Smoke alarms'], 2],
    ['Dining Area', [...base, 'Blinds and curtains', 'Smoke alarms'], 3],
    ['Kitchen', [...base, 'Cupboards, drawers and bench tops', 'Sink, taps and spouts', 'Stove, hobs and griller', 'Refrigerator', 'Microwave', 'Dishwasher', 'Smoke alarms'], 8],
    ['Main Bedroom', bedroom, 4],
    ['Bedroom 2', bedroom, 4],
    ['Bedroom 3', bedroom, 5],
    ['Bedroom 4', bedroom, 3],
    ['Main Bathroom', [...base, 'Bath, shower and shower screen', 'Toilet', 'Vanity, basin and taps', 'Exhaust fan', 'Towel rails and fittings'], 6],
    ['Bathroom 2', [...base, 'Bath, shower and shower screen', 'Toilet', 'Vanity, basin and taps', 'Exhaust fan'], 4],
    ['Laundry', [...base, 'Washer and dryer connections', 'Tub and taps'], 3],
    ['Hallway', [...base, 'Smoke alarms'], 2],
    ['Garage', ['Doors and locks', 'Walls and ceilings', 'Floor', 'Garage door and opener', 'Lights and power points'], 3],
    ['Back Yard', ['Fences and gates', 'Lawn and garden beds', 'Patio and deck', 'Hose bibs'], 4],
    ['Front Yard', ['Lawn and garden beds', 'Driveway and walkways', 'Mailbox'], 2],
    ['HVAC', ['Thermostat', 'Air filter', 'Outdoor unit'], 2],
  ];
  const comment =
    'Carpet stained in front of the closet and along the wall by the window; deep clean needed, replace if the stain does not lift';
  let photo = 0;
  return {
    ...REPORT,
    inspection: { ...REPORT.inspection, type: 'MOVE_OUT', templateLabel: 'Exit Inspection' },
    rooms: shape.map(([name, labels], room) => ({
      id: `area-${room}`,
      name,
      floorName: null,
      completionStatus: 'COMPLETED',
      skipReason: null,
      completedAt: '2026-10-29T20:00:00.000Z',
      checklist: labels.map((label, item) => ({
        id: `item-${room}-${item}`,
        label,
        isClean: room === 0 ? true : null,
        isUndamaged: room === 0 ? item !== 2 : null,
        isWorking: room === 0 ? true : null,
        comment: room % 3 === 1 && item === 2 ? comment : null,
      })),
      ...(room % 4 === 2
        ? { actions: [{ heading: 'Cleaning', items: [{ text: 'Clean the window tracks and wipe down every sill in the room', details: [], itemId: `item-${room}-3` }] }] }
        : {}),
    })),
    findings: [],
    photos: shape.flatMap(([, , count], room) =>
      Array.from({ length: count }, () => {
        photo += 1;
        return {
          id: `photo-${photo}`,
          roomId: `area-${room}`,
          label: null,
          notes: null,
          capturedAt: '2026-10-29T20:37:27.000Z',
          width: 1600,
          height: 1200,
          contentPath: `/api/v1/reports/tok/photos/photo-${photo}`,
        };
      }),
    ),
  };
}

/** The page's bottom padding: the content stops here and the footer begins below it. */
const CONTENT_BOTTOM = 56;

describe('page breaks in a long report', () => {
  // Rendered once: a 16-page report with 58 photographs takes a few seconds.
  let places: Awaited<ReturnType<typeof textPlaces>> = [];
  const isFooter = (text: string) => /^Page \d+ of \d+$/.test(text) || text.startsWith(REPORT.property.addressLine1);

  beforeAll(async () => {
    mockPhotoFetch();
    places = await textPlaces(await renderReportPdf(longMoveOut(), { apiOrigin: 'http://x' }));
    vi.unstubAllGlobals();
  }, 120_000);

  // The office, 2026-10-30: "LIGHTS AND POWER POINTS" printed across the
  // footer, over "Page 10 of 16" and the address. A row split at the foot of a
  // page drew its two-line label whole past the bottom, and cut its cells.
  it('never draws a row, or anything else, over the footer', () => {
    const intoFooter = places.filter((place) => !isFooter(place.str) && place.y < CONTENT_BOTTOM);
    expect(intoFooter).toEqual([]);
  });

  it('keeps each row whole: every line of a comment on one page', () => {
    const comment = longMoveOut().rooms[1]!.checklist[2]!.comment!;
    // Each printing of the comment, line by line, in reading order.
    const printings: Array<typeof places> = [];
    for (const place of places.filter((entry) => comment.includes(entry.str))) {
      if (place.str.startsWith('Carpet stained')) printings.push([]);
      printings.at(-1)?.push(place);
    }
    expect(printings.length).toBeGreaterThan(1);
    for (const lines of printings) {
      expect(lines.map((line) => line.str).join(' ')).toBe(comment);
      expect(new Set(lines.map((line) => line.page)).size).toBe(1);
    }
  });

  // The cover page was blank under "Room by room": the first room fitted, but
  // its bottom margin did not, and @react-pdf moved the whole room on.
  it('starts the first room on the cover page', () => {
    expect(places.find((place) => place.str === 'ENTRANCE')?.page).toBe(1);
  });

  it('never leaves a room’s header or its table headings alone at the foot of a page', () => {
    const rooms = longMoveOut().rooms;
    for (const room of rooms) {
      const header = places.find((place) => place.str === room.name.toUpperCase())!;
      const first = room.checklist[0]!.label.toUpperCase();
      const firstRow = places.find(
        (place) => place.page === header.page && place.y < header.y && place.str.startsWith(first.split(' ')[0]!),
      );
      expect(firstRow, `${room.name} starts with its first row on page ${header.page}`).toBeDefined();
    }
  });

  // A table carried on to the next page printed its letters with no columns.
  it('repeats the table headings on every page a table carries on to', () => {
    const labels = new Set(longMoveOut().rooms.flatMap((room) => room.checklist.map((row) => row.label.toUpperCase())));
    const lastPage = Math.max(...places.map((place) => place.page));
    for (let page = 1; page <= lastPage; page += 1) {
      const rows = places.filter((place) => place.page === page && labels.has(place.str));
      if (!rows.length) continue;
      const top = rows.reduce((high, place) => (place.y > high.y ? place : high));
      const heading = places.find(
        (place) => place.page === page && place.str === 'Room / item' && place.y > top.y,
      );
      expect(heading, `page ${page} heads its table`).toBeDefined();
    }
  });
});

describe('the cover with long values', () => {
  // Two inspectors and a long form name printed the four values over each
  // other and pushed "ROOMS INSPECTED" off the page.
  it('wraps them rather than printing one over another, inside the page', async () => {
    mockPhotoFetch();
    const pdf = await renderReportPdf(
      {
        ...REPORT,
        inspection: {
          ...REPORT.inspection,
          inspector: 'Lovely Mae Fernandez / Beatriz Gonzales / Field Tech',
          templateLabel: 'Exit Inspection with Pre-Listing Walkthrough',
        },
      },
      { apiOrigin: 'http://x' },
    );
    const cover = (await textPlaces(pdf)).filter(
      (place) => place.page === 1 && place.y > 600 && place.angle === 0,
    );
    for (const place of cover) expect(place.x + place.width).toBeLessThanOrEqual(612 - 44 + 0.5);
    for (const a of cover)
      for (const b of cover)
        if (a !== b && Math.abs(a.y - b.y) < 2)
          expect(a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5, `${a.str} | ${b.str}`).toBe(true);
  }, 60_000);
});

describe('the capture time on a photograph', () => {
  it('prints it on the photo in Texas time, and not for a time nobody has confirmed', async () => {
    mockPhotoFetch();
    const confirmed = { ...REPORT.photos[0]!, id: 'photo-1', captureTimeSource: 'DEVICE_CLOCK' as const };
    const unconfirmed = { ...REPORT.photos[0]!, id: 'photo-2', captureTimeSource: null };

    const pdf = await renderReportPdf(
      { ...REPORT, findings: [], photos: [confirmed, unconfirmed] },
      { apiOrigin: 'http://x' },
    );

    const text = (await pageTexts(pdf)).flat();
    // 16:12:17 UTC in July is 11:12:17 AM in Houston; it used to print 4:12 PM.
    expect(text.filter((line) => line === 'Jul 23, 2026, 11:12:17 AM CDT')).toHaveLength(1);
  }, 60_000);
});

describe('what each room needs, in the Comments column', () => {
  it('prints each action beside its item, the rest on an Other row, and no summary block', async () => {
    mockPhotoFetch();

    const pdf = await renderReportPdf(
      {
        ...REPORT,
        rooms: [
          {
            ...REPORT.rooms[0]!,
            actions: [
              { heading: 'Repairs / Maintenance', items: [{ text: 'Wipe down the door completely', details: [], itemId: 'item-1' }] },
              { heading: 'Cleaning', items: [{ text: 'Remove items left behind', details: [], itemId: null }] },
            ],
          },
        ],
      },
      { apiOrigin: 'http://x' },
    );

    const pages = await pageTexts(pdf);
    const text = pages.flat().join(' ');
    const at = (needle: string) => text.indexOf(needle);
    // Item labels print in capitals. Beside its item, before the next row.
    expect(at('DOORS AND LOCKS')).toBeGreaterThan(-1);
    expect(at('Wipe down the door completely')).toBeGreaterThan(at('DOORS AND LOCKS'));
    expect(at('Wipe down the door completely')).toBeLessThan(at('SMOKE ALARMS'));
    // About none of the items: on the Other row, after them.
    expect(at('OTHER')).toBeGreaterThan(at('SMOKE ALARMS'));
    expect(at('Remove items left behind')).toBeGreaterThan(at('OTHER'));
    // The verdict columns carry their whole names; there is no block below.
    expect(text).toContain('Undamaged');
    expect(text).not.toContain('Summary based on the recordings');
    expect(text).not.toContain('Repairs / Maintenance');
    // No timestamped point, no findings list (2026-10-07).
    expect(text).not.toMatch(/\[\d+:\d{2}\]/);
    expect(text).not.toContain('Summary of findings');
    expect(text).toContain('1 of 1');
  }, 60_000);
});

describe('what a move-in room has in good order, in the Comments column', () => {
  it('prints it beside its item, before what the item needs, the rest on the Other row', async () => {
    mockPhotoFetch();

    const pdf = await renderReportPdf(
      {
        ...REPORT,
        inspection: { ...REPORT.inspection, type: 'MOVE_IN' },
        rooms: [
          {
            ...REPORT.rooms[0]!,
            observations: [
              { text: 'Smoke detector is installed', itemId: 'item-2' },
              // Doors and locks is scored N: never "good" beside it.
              { text: 'Door looks good', itemId: 'item-1' },
              { text: 'Pantry shelves look good', itemId: null },
            ],
            actions: [{ heading: 'Cleaning', items: [{ text: 'Dust the smoke alarm cover', details: [], itemId: 'item-2' }] }],
          },
        ],
      },
      { apiOrigin: 'http://x' },
    );

    const text = (await pageTexts(pdf)).flat().join(' ');
    const at = (needle: string) => text.indexOf(needle);
    expect(at('Smoke detector is installed')).toBeGreaterThan(at('SMOKE ALARMS'));
    expect(at('Dust the smoke alarm cover')).toBeGreaterThan(at('Smoke detector is installed'));
    expect(text).not.toContain('Door looks good');
    expect(at('Pantry shelves look good')).toBeGreaterThan(at('OTHER'));
    expect(text).toContain('what the inspector said is in good order');
  }, 60_000);
});

describe("an occupied room's answers", () => {
  it('prints them under a Condition heading instead of three empty verdict columns', async () => {
    mockPhotoFetch();
    const answered = (id: string, label: string, textValue: string) => ({
      id,
      label,
      isClean: null,
      isUndamaged: null,
      isWorking: null,
      comment: null,
      responseType: 'CHOICE' as const,
      textValue,
    });

    const pdf = await renderReportPdf(
      {
        ...REPORT,
        rooms: [
          {
            ...REPORT.rooms[0]!,
            name: 'Entrance',
            checklist: [
              answered('occ-1', 'Room condition', 'Clean'),
              answered('occ-2', 'Overall condition', 'Good'),
            ],
          },
        ],
        findings: [],
        photos: [],
      },
      { apiOrigin: 'http://x' },
    );

    const text = (await pageTexts(pdf)).flat();
    expect(text).toContain('Condition');
    expect(text).toContain('Clean');
    expect(text).toContain('Good');
    // No verdict columns over rows that have no verdicts.
    expect(text).not.toContain('Undam.');
  }, 60_000);
});

/** A plain grey PNG of the given size: real pixels, for @react-pdf to decode. */
function png(width: number, height: number) {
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

/** The width and height, in points, each photograph is drawn at. */
async function drawnImageSizes(pdf: Buffer) {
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

describe('the photographs in the PDF', () => {
  it('are printed whole, in their own shape: an upright phone shot is not cut to a landscape box', async () => {
    const shots: Record<string, Buffer> = { 'photo-1': png(90, 160), 'photo-2': png(160, 120) };
    // Only the photographs; @react-pdf fetches its own WebAssembly too.
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const id = /photos\/([^?]+)/.exec(url)?.[1];
      if (!id || !shots[id]) return realFetch(input, init);
      return new Response(new Uint8Array(shots[id]), { status: 200, headers: { 'content-type': 'image/png' } });
    });
    const upright = { ...REPORT.photos[0]!, id: 'photo-1', contentPath: '/api/v1/reports/tok/photos/photo-1' };
    const landscape = { ...REPORT.photos[0]!, id: 'photo-2', contentPath: '/api/v1/reports/tok/photos/photo-2' };

    const pdf = await renderReportPdf({ ...REPORT, photos: [upright, landscape] }, { apiOrigin: 'http://x' });

    const drawn = await drawnImageSizes(pdf);
    expect(drawn).toHaveLength(2);
    // As tall as the box, 9:16 wide -- not 160 x 120 with its top and bottom cut off.
    expect(drawn[0]!.height).toBeCloseTo(213, 0);
    expect(drawn[0]!.width / drawn[0]!.height).toBeCloseTo(90 / 160, 2);
    // The full width of the box, 4:3.
    expect(drawn[1]!.width / drawn[1]!.height).toBeCloseTo(160 / 120, 2);
    expect(drawn[1]!.width).toBeLessThanOrEqual(160);
  }, 60_000);
});
