import { buildEntry, contextLabel } from '../src/lib/error-log';
import { toEntry } from '../src/lib/error-reporter';

/**
 * The job and area an error belongs to (2026-12-02).
 *
 * Error rows carried a message, a stack and a source, so a report from a
 * technician's phone could not be matched to a visit. They now carry the
 * inspection and area, and send them in the `context` the server already
 * takes -- it refuses any field it does not name, and a new one would have
 * cost every report in the request on a server not yet updated.
 */

const INSPECTION = 'a1b2c3d4-0000-4000-8000-000000000001';
const ROOM = '9b1f0c2e-0000-4000-8000-000000000002';

const entry = (context?: { inspectionId?: string; roomId?: string }, source = 'queued-write') =>
  buildEntry({ error: new Error('refused'), source, at: '2026-12-02T00:00:00.000Z', id: 'fixed-id', context });

describe('an error with a job', () => {
  it('keeps the ids it was given', () => {
    expect(entry({ inspectionId: INSPECTION, roomId: ROOM }).context).toEqual({ inspectionId: INSPECTION, roomId: ROOM });
  });

  it('keeps nothing when there is no id to keep', () => {
    expect(entry().context).toBeUndefined();
    expect(entry({ inspectionId: '' }).context).toBeUndefined();
  });

  it('keeps an id as an id, not as text', () => {
    // Nothing that is not an id character survives, so a value cannot carry a sentence into the log.
    expect(entry({ inspectionId: 'job-1 password=hunter2' }).context).toEqual({ inspectionId: 'job-1passwordhunter2' });
  });

  it('sends the source and both ids in the server’s context column', () => {
    expect(toEntry(entry({ inspectionId: INSPECTION, roomId: ROOM })).context).toBe(
      `queued-write inspection=${INSPECTION} room=${ROOM}`,
    );
  });

  it('sends the source alone, as before, when there is no job', () => {
    expect(toEntry(entry(undefined, 'render')).context).toBe('render');
  });

  it('stays inside the server’s 120 characters, leaving out an id rather than cutting it', () => {
    const label = contextLabel({ source: 'x'.repeat(70), context: { inspectionId: INSPECTION, roomId: ROOM } });

    expect(label.length).toBeLessThanOrEqual(120);
    expect(label).toContain(`inspection=${INSPECTION}`);
    expect(label).not.toContain('room=');
  });
});
