import type { LocalMedia } from '../src/domain/models';
import {
  RECOVERED_LABEL,
  RESCUE_AFTER_MS,
  estimatedSeconds,
  oldEnough,
  planArea,
  recordedAtFromName,
  recordingPath,
  rescueUnlistedRecordings,
  unlistedRecordings,
  type FoundRecording,
  type RescueDependencies,
} from '../src/media/recording-rescue';

/**
 * Takes the phone filmed and then lost track of (2026-12-02).
 *
 * A move-in walked on 2026-11-30 never reached the server, and the phone
 * showed every area Not started. A take is only listed once Submit is pressed
 * on its review screen; before that the next take replaces the draft slot and
 * leaves the file behind, unlisted and never sent. The rescue sends such takes
 * for a job the office has reopened. Ids and places invented.
 */

jest.mock('expo-file-system', () => ({ Directory: jest.fn(), File: jest.fn(), Paths: {} }));

const JOB = 'job-reopened';
const OTHER_JOB = 'job-finished';
const ME = 'tech-1';
const DAY = 24 * 60 * 60_000;
const NOW = Date.parse('2026-12-02T16:00:00Z');
const WALKED = Date.parse('2026-11-30T18:40:00Z');
const MB = 1024 * 1024;

/** A file as the phone's Documents folder would list it; `container` stands for the app's folder. */
const take = (
  inspectionId: string,
  roomId: string,
  at: number,
  sizeBytes: number,
  container = 'file:///var/mobile/Containers/Data/Application/NEW-UUID/Documents',
): FoundRecording => {
  const name = `recording-${at}-abc12.mp4`;
  return {
    uri: `${container}/inspection-recordings/${inspectionId}/${roomId}/${name}`,
    path: `${inspectionId}/${roomId}/${name}`,
    inspectionId,
    roomId,
    sizeBytes,
    recordedAtMs: at,
  };
};

function phone(overrides: Partial<RescueDependencies> & { files: FoundRecording[] }) {
  const sent: LocalMedia[] = [];
  const reports: { message: string; inspectionId?: string }[] = [];
  let noted: string[] = [];
  let ids = 0;
  const deps: RescueDependencies = {
    now: () => NOW,
    userId: () => ME,
    referencedUris: () => [],
    listFiles: () => overrides.files,
    jobsInProgress: async () => [JOB],
    rooms: async () => [
      { id: 'kitchen', name: 'Kitchen' },
      { id: 'bedroom-1', name: 'Bedroom 1' },
      { id: 'entrance', name: 'Entrance' },
    ],
    serverHasVideo: async (roomId) => roomId === 'entrance',
    send: async (media) => {
      sent.push(media);
    },
    report: async (message, inspectionId) => {
      reports.push({ message, inspectionId });
    },
    readNoted: async () => noted,
    writeNoted: async (paths) => {
      noted = paths;
    },
    newId: () => `local-media-recovered-${(ids += 1)}`,
    ...overrides,
  };
  return { deps, sent, reports, noted: () => noted };
}

describe('finding the takes the phone lost track of', () => {
  it("reads a take's own time from the name the camera gave it", () => {
    expect(recordedAtFromName(`recording-${WALKED}-x7k2p.mp4`)).toBe(WALKED);
    expect(recordedAtFromName('IMG_0042.MOV')).toBeNull();
  });

  it('knows a take by its place in the recordings folder, not by the app folder an update moved', () => {
    const before = take(JOB, 'kitchen', WALKED, MB, 'file:///var/mobile/Containers/Data/Application/OLD-UUID/Documents');
    const after = take(JOB, 'kitchen', WALKED, MB);
    expect(recordingPath(before.uri)).toBe(recordingPath(after.uri));
    // A record written before the update still owns the file.
    expect(unlistedRecordings([after], [before.uri])).toEqual([]);
  });

  it('counts a take as lost only when no record and no draft points at it', () => {
    const listed = take(JOB, 'kitchen', WALKED, MB);
    const draft = take(JOB, 'bedroom-1', WALKED + 1, MB);
    const lost = take(JOB, 'entrance', WALKED + 2, MB);
    expect(unlistedRecordings([listed, draft, lost], [listed.uri, draft.uri, null, undefined])).toEqual([lost]);
  });

  it('leaves a take younger than half a day alone: a walk in progress is the technician’s', () => {
    expect(oldEnough({ recordedAtMs: NOW - RESCUE_AFTER_MS + 60_000 }, NOW)).toBe(false);
    expect(oldEnough({ recordedAtMs: NOW - RESCUE_AFTER_MS }, NOW)).toBe(true);
    expect(oldEnough({ recordedAtMs: null }, NOW)).toBe(false);
  });

  it('claims a duration from the size inside what the server accepts', () => {
    expect(estimatedSeconds(0)).toBe(1);
    expect(estimatedSeconds(10 * MB)).toBeGreaterThan(20);
    expect(estimatedSeconds(10_000 * MB)).toBeLessThanOrEqual(1800);
  });

  it("makes the largest take an area's walkthrough only when the server has none, and keeps the rest", () => {
    const short = take(JOB, 'kitchen', WALKED, 5 * MB);
    const full = take(JOB, 'kitchen', WALKED + 60_000, 80 * MB);
    expect(planArea([short, full], false).map((plan) => [plan.file, plan.recordingType])).toEqual([
      [full, 'PRIMARY_AREA'],
      [short, 'ADDITIONAL_ISSUE'],
    ]);
    expect(planArea([short, full], true).map((plan) => plan.recordingType)).toEqual([
      'ADDITIONAL_ISSUE',
      'ADDITIONAL_ISSUE',
    ]);
  });
});

describe('sending them', () => {
  it('queues every lost take of a reopened job into its area, dated when it was filmed, and says so once', async () => {
    const kitchen = take(JOB, 'kitchen', WALKED, 90 * MB);
    const bedroom = take(JOB, 'bedroom-1', WALKED + 5 * 60_000, 60 * MB);
    const bedroomRetake = take(JOB, 'bedroom-1', WALKED + 4 * 60_000, 4 * MB);
    // The server already has a video here (a later test take), so this one goes alongside it.
    const entrance = take(JOB, 'entrance', WALKED - 60_000, 30 * MB);
    const { deps, sent, reports } = phone({ files: [kitchen, bedroom, bedroomRetake, entrance] });

    const outcome = await rescueUnlistedRecordings(deps);

    expect(sent.map((media) => [media.roomId, media.recordingType, media.uri])).toEqual([
      ['kitchen', 'PRIMARY_AREA', kitchen.uri],
      ['bedroom-1', 'PRIMARY_AREA', bedroom.uri],
      ['bedroom-1', 'ADDITIONAL_ISSUE', bedroomRetake.uri],
      ['entrance', 'ADDITIONAL_ISSUE', entrance.uri],
    ]);
    expect(sent[0]).toMatchObject({
      inspectionId: JOB,
      ownerUserId: ME,
      roomName: 'Kitchen',
      recordedAt: new Date(WALKED).toISOString(),
    });
    expect(sent[0]?.id.startsWith('local-media-')).toBe(true);
    expect(sent[0]?.label).toBeUndefined();
    expect(sent[3]).toMatchObject({ label: RECOVERED_LABEL, category: 'OTHER' });
    expect(new Set(sent.map((media) => media.id)).size).toBe(4);

    expect(outcome.sent).toEqual([{ inspectionId: JOB, primary: 2, extra: 2, bytes: 184 * MB }]);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.inspectionId).toBe(JOB);
    expect(reports[0]?.message).toContain('Recovered 4 recordings');
    expect(reports[0]?.message).toContain('filmed 2026-11-30');
  });

  it("leaves a take whose job is not in progress for this technician on the phone, and says so only once", async () => {
    const leftover = take(OTHER_JOB, 'kitchen', WALKED - 30 * DAY, 50 * MB);
    const first = phone({ files: [leftover] });

    const outcome = await rescueUnlistedRecordings(first.deps);
    expect(first.sent).toEqual([]);
    expect(outcome.leftAlone).toBe(1);
    expect(first.reports).toHaveLength(1);
    expect(first.reports[0]).toMatchObject({ inspectionId: OTHER_JOB });
    expect(first.reports[0]?.message).toContain('left on the phone');

    const again = phone({ files: [leftover], readNoted: async () => first.noted() });
    await rescueUnlistedRecordings(again.deps);
    expect(again.sent).toEqual([]);
    expect(again.reports).toEqual([]);
  });

  it('decides nothing without signal: the job list unread means everything waits for the next launch', async () => {
    const lost = take(JOB, 'kitchen', WALKED, 90 * MB);
    const { deps, sent, reports, noted } = phone({
      files: [lost],
      jobsInProgress: async () => {
        throw new Error('Network request failed');
      },
    });
    const outcome = await rescueUnlistedRecordings(deps);
    expect(sent).toEqual([]);
    expect(reports).toEqual([]);
    expect(noted()).toEqual([]);
    expect(outcome.retryLater).toEqual([JOB]);
  });

  it("sends nothing for a job when one area's server state cannot be read: all of it or none", async () => {
    const kitchen = take(JOB, 'kitchen', WALKED, 90 * MB);
    const bedroom = take(JOB, 'bedroom-1', WALKED, 60 * MB);
    const { deps, sent } = phone({
      files: [kitchen, bedroom],
      serverHasVideo: async (roomId) => {
        if (roomId === 'bedroom-1') throw new Error('The area still has a take of its own waiting on this phone.');
        return false;
      },
    });
    const outcome = await rescueUnlistedRecordings(deps);
    expect(sent).toEqual([]);
    expect(outcome.retryLater).toEqual([JOB]);
  });

  it('touches nothing filmed today, for a job the office has not given back, or with nobody signed in', async () => {
    const today = take(JOB, 'kitchen', NOW - 60 * 60_000, 90 * MB);
    const recent = phone({ files: [today] });
    await rescueUnlistedRecordings(recent.deps);
    expect(recent.sent).toEqual([]);
    expect(recent.reports).toEqual([]);

    const signedOut = phone({ files: [take(JOB, 'kitchen', WALKED, 90 * MB)], userId: () => null });
    await rescueUnlistedRecordings(signedOut.deps);
    expect(signedOut.sent).toEqual([]);
  });

  it('leaves a take for an area the job no longer has', async () => {
    const gone = take(JOB, 'old-room', WALKED, 40 * MB);
    const { deps, sent, reports } = phone({ files: [gone] });
    const outcome = await rescueUnlistedRecordings(deps);
    expect(sent).toEqual([]);
    expect(outcome.leftAlone).toBe(1);
    expect(reports[0]?.message).toContain('left on the phone');
  });
});
