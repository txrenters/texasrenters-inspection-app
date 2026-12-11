import { UserRole } from '@texasrenters/shared';

import { ReportShareService } from '../src/admin/report-share.service';
import type { AuthenticatedUser } from '../src/common/auth';

/**
 * A move-in has two reports (the office, 2026-12-12): Good, the report it has
 * always had, which an owner is sent; and Needs review, for the office, of
 * only what the walkthrough said is not in good order. Ids and names invented.
 */

const ORG = '40000000-0000-4000-8000-000000000001';
const JOB = '40000000-0000-4000-8000-000000000010';

const person: AuthenticatedUser = {
  id: '40000000-0000-4000-8000-000000000030',
  authUserId: 'auth-me',
  organizationId: ORG,
  displayName: 'Ada Lane',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:read', 'reports:share'],
  mustChangePassword: false,
  principalType: 'USER',
};

const item = (id: string, label: string) => ({
  id,
  label,
  keywords: [],
  kind: 'ROOM',
  responseType: 'STATUS',
  unit: null,
});
const WALLS = item('item-walls', 'Walls and ceilings');
const FLOOR = item('item-floor', 'Floor and coverings');
const LIGHTS = item('item-lights', 'Lights and power points');
const DOORS = item('item-doors', 'Doors and locks');

const scored = (
  checklistItem: ReturnType<typeof item>,
  [isClean, isUndamaged, isWorking]: [boolean | null, boolean | null, boolean | null],
  comment: string | null = null,
) => ({ isClean, isUndamaged, isWorking, comment, textValue: null, numericValue: null, checklistItem });

const photo = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  label: null,
  notes: null,
  capturedAt: new Date('2026-12-10T20:30:00Z'),
  captureTimeSource: 'VIDEO_OFFSET',
  width: 1080,
  height: 1920,
  checklistItem: null,
  checklistItemId: null,
  captureType: 'AREA_OVERVIEW',
  findingId: null,
  finding: null,
  ...extra,
});

const recording = (id: string) => ({ id, transcriptionJob: { segments: [{ text: 'Spoken.' }] } });
const summary = (mediaId: string, actions: unknown[], observations: unknown[] = []) => ({
  version: 3,
  mediaIds: [mediaId],
  recordings: [{ mediaId, label: null, lines: [{ start: 0, text: 'Spoken.' }] }],
  actions,
  observations,
});

const area = (id: string, name: string, extra: Record<string, unknown>) => ({
  id,
  propertyAreaId: `property-${id}`,
  completionStatus: 'COMPLETED',
  skipReason: null,
  completedAt: new Date(),
  recordingSummary: null,
  propertyArea: { name, source: 'FLOOR_PLAN', floor: null, checklistItems: [WALLS, FLOOR, LIGHTS, DOORS] },
  checklistResponses: [],
  photos: [],
  media: [],
  ...extra,
});

const AREAS = [
  // The technician scored the walls N, said the fan needs balancing, and the
  // AI filed a still under something it spotted on the floor.
  area('kitchen', 'Kitchen', {
    recordingSummary: summary(
      'media-kitchen',
      [
        {
          group: 'REPAIRS',
          items: [
            { text: 'Balance the ceiling fan', details: [], itemId: 'item-lights', itemLabel: 'Lights and power points' },
            { text: 'Remove the paint cans', details: [], itemId: null, itemLabel: null },
          ],
        },
      ],
      [{ text: 'Floor is in good shape', itemId: 'item-floor', itemLabel: 'Floor and coverings' }],
    ),
    media: [recording('media-kitchen')],
    checklistResponses: [
      scored(WALLS, [true, false, true], 'Patch is visible'),
      scored(FLOOR, [true, true, true]),
      scored(LIGHTS, [true, true, true]),
      scored(DOORS, [true, true, true]),
    ],
    photos: [
      photo('kitchen-wide'),
      photo('kitchen-floor-wide', { checklistItem: { label: 'Floor and coverings' }, checklistItemId: 'item-floor' }),
      photo('kitchen-walls', { checklistItem: { label: 'Walls and ceilings' }, checklistItemId: 'item-walls' }),
      photo('kitchen-still', {
        captureType: 'VIDEO_FRAME_SNAPSHOT',
        findingId: 'finding-1',
        finding: { reviewStatus: 'PENDING_REVIEW', title: 'Floor: scratch near the island' },
      }),
    ],
  }),
  // Everything in good order: the Good report's, and no part of this one.
  area('hall', 'Hallway', {
    recordingSummary: summary('media-hall', [], [{ text: 'Walls look good', itemId: 'item-walls', itemLabel: 'Walls and ceilings' }]),
    media: [recording('media-hall')],
    checklistResponses: [scored(WALLS, [true, true, true]), scored(FLOOR, [true, true, true])],
    photos: [photo('hall-wide')],
  }),
  // Nothing scored or said, but the office confirmed a finding from the video.
  area('bath', 'Bathroom', {
    photos: [
      photo('bath-wide'),
      photo('bath-still', {
        captureType: 'VIDEO_FRAME_SNAPSHOT',
        findingId: 'finding-2',
        finding: { reviewStatus: 'APPROVED', title: 'Tub: caulk is missing' },
      }),
    ],
  }),
];

function reportFor(kind: string | undefined, inspectionType = 'MOVE_IN') {
  const prisma = {
    inspectionMedia: { findMany: jest.fn().mockResolvedValue([]) },
    inspectionReportShare: {
      findUnique: jest.fn().mockResolvedValue({
        inspectionId: JOB,
        organizationId: ORG,
        ...(kind ? { kind } : {}),
        expiresAt: new Date(Date.now() + 3_600_000),
        revokedAt: null,
      }),
    },
    inspection: {
      findUnique: jest.fn().mockResolvedValue({
        inspectionType,
        assignments: [],
        status: 'TECHNICIAN_SUBMITTED',
        scheduledAt: new Date(),
        completedAt: new Date(),
        propertywareBuilding: null,
        propertywareUnit: null,
        areas: AREAS,
        findings: [],
      }),
    },
    inspectionFinding: { findMany: jest.fn().mockResolvedValue([]) },
  };
  return new ReportShareService(prisma as never).publicReport('a-token');
}

describe("a move-in's Needs review report", () => {
  it('prints only the rooms with something to look at, and of each only that', async () => {
    const report = await reportFor('NEEDS_REVIEW');

    expect(report).toMatchObject({ variant: 'NEEDS_REVIEW', roomsWalked: 3 });
    // The hallway is in good order throughout: it is on the Good report.
    expect(report.rooms.map((room) => room.name)).toEqual(['Kitchen', 'Bathroom']);

    const kitchen = report.rooms[0];
    // The row scored N, and the row the inspector said needs work; not the
    // floor and the doors, which were scored Y and nothing was said about.
    expect(kitchen.checklist.map((row) => row.label)).toEqual(['Walls and ceilings', 'Lights and power points']);
    expect(kitchen.checklist[0]).toMatchObject({ isUndamaged: false, comment: 'Patch is visible' });
    // Everything the walkthrough said the room needs -- the Good report sends none of it.
    expect(kitchen.actions?.flatMap((group) => group.items.map((action) => action.text))).toEqual([
      'Balance the ceiling fan',
      'Remove the paint cans',
    ]);
    // What is in good order is the Good report's to say.
    expect(kitchen.observations).toBeUndefined();
    expect(JSON.stringify(report)).not.toContain('Floor is in good shape');

    // The bathroom has no row to show, only what the office confirmed.
    expect(report.rooms[1].checklist).toEqual([]);
  });

  it('prints the photographs filed under what was found, and under the rows it shows', async () => {
    const report = await reportFor('NEEDS_REVIEW');

    expect(report.photos.map((printed) => [printed.id, printed.label])).toEqual([
      ['kitchen-walls', 'Walls and ceilings'],
      // Nobody has looked at this one yet, and the caption says so.
      ['kitchen-still', 'Floor: scratch near the island (not yet reviewed)'],
      ['bath-still', 'Tub: caulk is missing'],
    ]);
    // Never sent: how a photograph was filed, or under which finding.
    expect(JSON.stringify(report.photos)).not.toMatch(/captureType|findingId|reviewStatus|checklistItemId/);
  });

  it('leaves the Good report as it was: every room, what is in good order, no work list, no unconfirmed still', async () => {
    for (const kind of ['INSPECTION', undefined]) {
      const report = await reportFor(kind);

      expect(report).not.toHaveProperty('variant');
      // In the office's room order, as every report prints.
      expect(report.rooms.map((room) => room.name)).toEqual(['Kitchen', 'Bathroom', 'Hallway']);
      expect(report.rooms[0].checklist).toHaveLength(4);
      expect(report.rooms[0].observations).toEqual([{ text: 'Floor is in good shape', itemId: 'item-floor' }]);
      expect(JSON.stringify(report)).not.toMatch(/Balance the ceiling fan|Remove the paint cans|scratch near the island/);
      expect(report.photos.map((printed) => printed.id)).toEqual([
        'kitchen-wide',
        'kitchen-floor-wide',
        'kitchen-walls',
        'bath-wide',
        'bath-still',
        'hall-wide',
      ]);
      // A confirmed still keeps the caption it always had on the owner's report.
      expect(report.photos.find((printed) => printed.id === 'bath-still')?.label).toBeNull();
    }
  });

  it('is a move-in report only: the same link on any other inspection serves its one report', async () => {
    const report = await reportFor('NEEDS_REVIEW', 'MOVE_OUT');

    expect(report).not.toHaveProperty('variant');
    expect(report.rooms).toHaveLength(3);
  });
});

describe("opening a move-in's two reports", () => {
  function harness(inspectionType: string) {
    const tx = {
      inspectionReportShare: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'share-1', ...data })),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      inspection: { findFirst: jest.fn().mockResolvedValue({ id: JOB, inspectionType }) },
      inspectionReportShare: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
    };
    return { tx, prisma, service: new ReportShareService(prisma as never, undefined as never) };
  }

  it('opens Needs review through an hour-long link of its own kind', async () => {
    const { tx, prisma, service } = harness('MOVE_IN');

    const { sharePath } = await service.openReport(person, JOB, true);

    const data = tx.inspectionReportShare.create.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data).toMatchObject({ inspectionId: JOB, kind: 'NEEDS_REVIEW', preview: true });
    expect(data).not.toHaveProperty('recipientEmail');
    expect(sharePath).toBe(`/report/${data.token as string}`);
    // A Good link still open is not handed back for it, nor the other way round.
    expect(prisma.inspectionReportShare.findFirst.mock.calls[0]![0].where).toMatchObject({ kind: 'NEEDS_REVIEW' });
    expect(tx.auditLog.create.mock.calls[0]![0].data.metadata).toMatchObject({ kind: 'NEEDS_REVIEW' });
  });

  it('opens Good as the report always opened', async () => {
    const { tx, prisma, service } = harness('MOVE_IN');

    await service.openReport(person, JOB);

    expect(tx.inspectionReportShare.create.mock.calls[0]![0].data).toMatchObject({ kind: 'INSPECTION', preview: true });
    expect(prisma.inspectionReportShare.findFirst.mock.calls[0]![0].where).toMatchObject({ kind: 'INSPECTION' });
  });

  it('refuses Needs review on anything but a move-in', async () => {
    const { tx, service } = harness('MOVE_OUT');

    await expect(service.openReport(person, JOB, true)).rejects.toMatchObject({
      code: 'REPORT_NEEDS_REVIEW_MOVE_IN_ONLY',
    });
    expect(tx.inspectionReportShare.create).not.toHaveBeenCalled();
  });

  it('never makes a Needs review link to send: an owner is sent the Good report', async () => {
    const { tx, service } = harness('MOVE_IN');

    await expect(service.createShare(person, JOB, 'owner@example.com', 'NEEDS_REVIEW' as never)).rejects.toMatchObject({
      code: 'REPORT_NOT_SHAREABLE',
    });
    expect(tx.inspectionReportShare.create).not.toHaveBeenCalled();
  });
});
