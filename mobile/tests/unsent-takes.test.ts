import type { InspectionRoom, LocalMedia } from '../src/domain/models';
import {
  SEND_UNSUBMITTED_AFTER_MS,
  UNSUBMITTED_LABEL,
  sentMessage,
  takesAfterSubmit,
  takesDue,
  unsubmittedMedia,
  waitingTakes,
} from '../src/media/unsent-takes';
import { reviewingTake, sendUnsentTakes } from '../src/media/unsent-takes.phone';
import { useDemoStore } from '../src/stores/demo.store';
import { areaActionLabel, deriveAreaStatus } from '../src/utils/area-status';
import { unsentLocalEvidence } from '../src/utils/clear-cache-guard';
import { planEndJob } from '../src/utils/end-job';

/**
 * Takes filmed and never submitted (2026-12-02).
 *
 * A take became an upload only when Submit was pressed on the review screen.
 * One slot on the phone held it until then, and the next take replaced the
 * slot, so a take left on the review screen -- the technician went to Jobber,
 * the app was closed, the next room was filmed first -- was never sent and its
 * area read "Not started". A whole move-in reached the server as nothing that
 * way. Each take now waits in its own entry, its area says so, and the phone
 * sends it itself. Ids and places invented.
 */

const mockEnqueued: LocalMedia[] = [];
const mockReported: { message: string; source: string; inspectionId?: string }[] = [];

jest.mock('../src/repositories', () => ({
  repositories: {
    uploads: {
      enqueue: async (media: LocalMedia) => {
        mockEnqueued.push(media);
        return { id: `local-upload-${media.id}` };
      },
    },
  },
}));

jest.mock('../src/lib/error-log', () => ({
  reportError: async (error: Error, options: { source: string; context?: { inspectionId?: string } }) => {
    mockReported.push({ message: error.message, source: options.source, inspectionId: options.context?.inspectionId });
  },
}));

const ME = 'tech-1';
const JOB = 'job-1';
const OTHER_JOB = 'job-2';
const NOW = Date.parse('2026-12-02T18:00:00Z');
const MINUTE = 60_000;

const take = (id: string, over: Partial<LocalMedia> = {}): LocalMedia => ({
  id,
  ownerUserId: ME,
  inspectionId: JOB,
  roomId: 'kitchen',
  roomName: 'Kitchen',
  propertyAddress: '1 Example Way',
  recordingType: 'PRIMARY_AREA',
  uri: `file:///Documents/inspection-recordings/${JOB}/kitchen/recording-${id}.mp4`,
  durationSeconds: 90,
  estimatedSizeMb: 40,
  recordedAt: new Date(NOW - 20 * MINUTE).toISOString(),
  note: '',
  captureSummary: { coverageStatus: 'INCOMPLETE', manualConfirmation: false } as LocalMedia['captureSummary'],
  ...over,
});

const ago = (minutes: number) => new Date(NOW - minutes * MINUTE).toISOString();

describe('which waiting takes go', () => {
  const drafts = [
    take('old', { recordedAt: ago(16) }),
    take('fresh', { recordedAt: ago(2), roomId: 'bath' }),
    take('someone-else', { ownerUserId: 'tech-2' }),
    take('other-job', { inspectionId: OTHER_JOB, recordedAt: ago(30) }),
  ];

  it('waits the full interval while the technician is still in the app', () => {
    expect(SEND_UNSUBMITTED_AFTER_MS).toBe(15 * MINUTE);
    expect(takesDue(drafts, { userId: ME, now: NOW, reason: 'waited' }).map((item) => item.id)).toEqual([
      'old',
      'other-job',
    ]);
  });

  it('sends every one of theirs when they leave the app, open it again, or end the job', () => {
    expect(takesDue(drafts, { userId: ME, now: NOW, reason: 'left-app' }).map((item) => item.id)).toEqual([
      'fresh',
      'old',
      'other-job',
    ]);
    expect(takesDue(drafts, { userId: ME, now: NOW, reason: 'launch' })).toHaveLength(3);
    expect(
      takesDue(drafts, { userId: ME, now: NOW, reason: 'end-job', inspectionId: JOB }).map((item) => item.id),
    ).toEqual(['fresh', 'old']);
  });

  it('leaves the take on the review screen alone while the app is open, but not once it was closed on it', () => {
    // Android reports "background" for the app's own full-screen player.
    const reviewing = 'old';
    for (const reason of ['left-app', 'waited'] as const)
      expect(takesDue(drafts, { userId: ME, now: NOW, reason, reviewing }).map((item) => item.id)).not.toContain(
        'old',
      );
    expect(takesDue(drafts, { userId: ME, now: NOW, reason: 'launch', reviewing }).map((item) => item.id)).toContain(
      'old',
    );
  });

  it("never sends another technician's take, or anything with nobody signed in", () => {
    expect(takesDue(drafts, { userId: 'tech-2', now: NOW, reason: 'left-app' }).map((item) => item.id)).toEqual([
      'someone-else',
    ]);
    expect(takesDue(drafts, { userId: null, now: NOW, reason: 'left-app' })).toEqual([]);
  });

  it("lists an area's waiting takes newest first", () => {
    const list = [take('a', { recordedAt: ago(9) }), take('b', { recordedAt: ago(3) }), take('c', { roomId: 'bath' })];
    expect(waitingTakes(list, { userId: ME, roomId: 'kitchen' }).map((item) => item.id)).toEqual(['b', 'a']);
  });
});

describe('what a waiting take is sent as', () => {
  it('a walkthrough as the area walkthrough, unconfirmed and dated to when it was filmed', () => {
    const walkthrough = take('w', { note: 'typed and abandoned' });
    const sent = unsubmittedMedia(walkthrough, { drafts: [walkthrough], media: [], id: 'local-media-unsent-1' });

    expect(sent).toMatchObject({
      id: 'local-media-unsent-1',
      recordingType: 'PRIMARY_AREA',
      uri: walkthrough.uri,
      roomName: 'Kitchen',
      propertyAddress: '1 Example Way',
      recordedAt: walkthrough.recordedAt,
      note: '',
    });
    expect(sent.captureSummary?.manualConfirmation).toBe(false);
  });

  it('an extra clip when the phone holds a later walkthrough of the area, so nothing newer is displaced', () => {
    const first = take('first', { recordedAt: ago(20) });
    const second = take('second', { recordedAt: ago(10) });
    const submitted = take('local-media-9', { recordedAt: ago(5), uri: 'file:///submitted.mp4' });

    for (const context of [
      { drafts: [first, second], media: [] },
      { drafts: [first], media: [submitted] },
    ]) {
      const sent = unsubmittedMedia(first, { ...context, id: 'local-media-unsent-2' });
      expect(sent).toMatchObject({ recordingType: 'ADDITIONAL_ISSUE', label: UNSUBMITTED_LABEL, category: 'OTHER' });
      expect(sent.captureSummary).toBeUndefined();
    }
    // The newer one stays the walkthrough.
    expect(unsubmittedMedia(second, { drafts: [first, second], media: [], id: 'x' }).recordingType).toBe(
      'PRIMARY_AREA',
    );
  });

  it("an extra clip with the review screen's defaults", () => {
    const clip = take('clip', { recordingType: 'ADDITIONAL_ISSUE', captureSummary: undefined });
    expect(unsubmittedMedia(clip, { drafts: [clip], media: [], id: 'x' })).toMatchObject({
      recordingType: 'ADDITIONAL_ISSUE',
      label: 'Kitchen additional evidence',
      category: 'OTHER',
    });
    const named = take('named', { recordingType: 'ADDITIONAL_ISSUE', label: ' Leak under sink ', category: 'ADDITIONAL_DAMAGE' });
    expect(unsubmittedMedia(named, { drafts: [named], media: [], id: 'x' })).toMatchObject({
      label: 'Leak under sink',
      category: 'ADDITIONAL_DAMAGE',
    });
  });
});

describe('submitting a take', () => {
  it('drops its waiting entry and turns an earlier walkthrough of the area into an extra clip', () => {
    const earlier = take('earlier', { recordedAt: ago(12) });
    const other = take('other-room', { roomId: 'bath', recordedAt: ago(14) });
    const chosen = take('chosen', { recordedAt: ago(4) });
    const saved = { ...chosen, id: 'local-media-1', recordedAt: new Date(NOW).toISOString() };

    const after = takesAfterSubmit([chosen, earlier, other], saved);

    expect(after.map((item) => item.id)).toEqual(['earlier', 'other-room']);
    expect(after[0]).toMatchObject({ recordingType: 'ADDITIONAL_ISSUE', label: UNSUBMITTED_LABEL });
    expect(after[1]?.recordingType).toBe('PRIMARY_AREA');
  });
});

describe('the store', () => {
  beforeEach(() => {
    useDemoStore.setState({ selectedUserId: ME, draftRecordings: [], media: [], uploads: [], roomOverrides: {} });
  });

  it('keeps a take when the next one is filmed, where the single slot dropped it', () => {
    const { addDraftRecording } = useDemoStore.getState();
    addDraftRecording(take('kitchen-take'));
    addDraftRecording(take('bath-take', { roomId: 'bath' }));

    expect(useDemoStore.getState().draftRecordings.map((item) => item.id)).toEqual(['bath-take', 'kitchen-take']);
  });

  it('takes a take off the waiting list when it is submitted or discarded', () => {
    const { addDraftRecording, saveMedia, removeDraftRecording } = useDemoStore.getState();
    const submitted = take('submitted');
    addDraftRecording(submitted);
    addDraftRecording(take('discarded', { roomId: 'bath' }));

    saveMedia({ ...submitted, id: 'local-media-1' });
    removeDraftRecording('discarded');

    expect(useDemoStore.getState().draftRecordings).toEqual([]);
  });

  it('keeps the take a phone had in the old single slot when it is updated', async () => {
    const options = useDemoStore.persist.getOptions();
    if (!options.storage || !options.name) throw new Error('The demo store is not persisted');
    const left = take('left-in-slot');
    await options.storage.setItem(options.name, {
      state: { selectedUserId: ME, media: [], draftRecording: left },
      version: 0,
    } as never);

    await useDemoStore.persist.rehydrate();

    const state = useDemoStore.getState() as ReturnType<typeof useDemoStore.getState> & { draftRecording?: unknown };
    expect(state.draftRecordings.map((item) => item.id)).toEqual(['left-in-slot']);
    expect(state.draftRecording).toBeUndefined();
  });
});

describe('sending them from the phone', () => {
  beforeEach(() => {
    mockEnqueued.length = 0;
    mockReported.length = 0;
    jest.useFakeTimers({ now: NOW });
    useDemoStore.setState({
      selectedUserId: ME,
      media: [],
      uploads: [],
      roomOverrides: {},
      draftRecordings: [
        take('kitchen-take', { recordedAt: ago(16) }),
        take('bath-take', { roomId: 'bath', roomName: 'Bathroom', recordedAt: ago(3) }),
        take('elsewhere', { inspectionId: OTHER_JOB, recordedAt: ago(1) }),
      ],
    });
  });
  afterEach(() => jest.useRealTimers());

  it('queues only the old enough ones while the app stays open, each once', async () => {
    expect(sendUnsentTakes({ reason: 'waited' })).toBe(1);
    expect(sendUnsentTakes({ reason: 'waited' })).toBe(0);
    await Promise.resolve();

    const state = useDemoStore.getState();
    expect(state.draftRecordings.map((item) => item.id)).toEqual(['bath-take', 'elsewhere']);
    expect(state.media).toHaveLength(1);
    expect(state.media[0]?.id).toMatch(/^local-media-unsent-/);
    expect(state.media[0]?.uri).toContain('recording-kitchen-take');
    expect(mockEnqueued.map((item) => item.id)).toEqual([state.media[0]?.id]);
    // The area reads as a video on its way, as after Submit.
    expect(state.roomOverrides.kitchen).toMatchObject({ completionStatus: 'RECORDING_SAVED', uploadStatus: 'PENDING' });
  });

  it("queues all of the technician's when they leave the app, and says so once per job", async () => {
    expect(sendUnsentTakes({ reason: 'left-app' })).toBe(3);
    await Promise.resolve();

    expect(useDemoStore.getState().draftRecordings).toEqual([]);
    expect(mockEnqueued).toHaveLength(3);
    // Newest job first, as the takes are.
    expect(mockReported).toEqual([
      expect.objectContaining({ source: 'unsent-take', inspectionId: OTHER_JOB }),
      {
        source: 'unsent-take',
        inspectionId: JOB,
        message: `Sent 2 videos the technician filmed and did not submit (filmed from ${ago(16)}), when the technician left the app: Bathroom, Kitchen`,
      },
    ]);
  });

  it('keeps the take open on the review screen until that screen is gone', () => {
    const gone = reviewingTake('bath-take');
    expect(sendUnsentTakes({ reason: 'left-app' })).toBe(2);
    expect(useDemoStore.getState().draftRecordings.map((item) => item.id)).toEqual(['bath-take']);

    gone();
    expect(sendUnsentTakes({ reason: 'left-app' })).toBe(1);
    expect(useDemoStore.getState().draftRecordings).toEqual([]);
  });

  it("End job sends that job's alone", () => {
    expect(sendUnsentTakes({ reason: 'end-job', inspectionId: JOB })).toBe(2);
    expect(useDemoStore.getState().draftRecordings.map((item) => item.id)).toEqual(['elsewhere']);
  });
});

describe('the area and the job', () => {
  const room = (over: Partial<InspectionRoom> = {}): InspectionRoom => ({
    id: 'kitchen',
    inspectionId: JOB,
    propertyAreaId: 'area-1',
    name: 'Kitchen',
    floorName: 'Ground Floor',
    order: 1,
    isRequired: true,
    inspectionType: 'MOVE_IN',
    completionStatus: 'NOT_STARTED',
    uploadStatus: 'PENDING',
    processingStatus: 'NOT_STARTED',
    ...over,
  });

  it('says "Video not sent" where it said "Not started"', () => {
    expect(deriveAreaStatus(room()).status).toBe('NOT_STARTED');
    const waiting = deriveAreaStatus(room({ unsentTakes: 1 }));
    expect(waiting).toMatchObject({ status: 'NOT_SUBMITTED', label: 'Video not sent', needsAttention: true });
    expect(areaActionLabel(waiting.status)).toBe('Review video');
    expect(deriveAreaStatus(room({ unsentTakes: 2, photoCount: 4 })).detail).toContain('2 videos');
    // A finished area stays finished.
    expect(deriveAreaStatus(room({ unsentTakes: 1, completionStatus: 'COMPLETED' })).status).toBe('COMPLETED');
  });

  it('lets End job go with an area whose only video is waiting, since End job sends it', () => {
    const plan = planEndJob(
      [{ key: 'inspection', kind: 'INSPECTION', state: 'PART', title: 'Move-in inspection' } as never],
      {
        canSubmit: false,
        incompleteRequiredRooms: [{ ...room({ unsentTakes: 1 }) }, { ...room({ id: 'bath', name: 'Bathroom' }) }],
      },
    );
    expect(plan.blockers[0]?.message).toBe('1 required area is not finished: Bathroom. Still sending their video: Kitchen.');
  });

  it('counts a waiting take as a video Clear Local Cache would lose', () => {
    expect(unsentLocalEvidence({ uploads: [], snapshots: [], waitingTakes: [take('w')] })).toEqual({ videos: 1, photos: 0 });
  });

  it('names what was sent, for the error log', () => {
    expect(sentMessage([take('a', { recordedAt: ago(16) })], 'waited')).toBe(
      `Sent 1 video the technician filmed and did not submit (filmed from ${ago(16)}), 15 minutes after filming: Kitchen`,
    );
  });
});
