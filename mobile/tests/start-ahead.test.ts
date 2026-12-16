import { texasToday } from '../src/utils/job-day';
import { startAheadWarning } from '../src/utils/start-ahead';

/**
 * Start job asks first only on a job booked for a later Texas day (2026-12-17):
 * a Dec 14 walk was started on a Dec 24 job at another house and filed there.
 */
describe('Start job on a job booked for another day', () => {
  const address = '100 Example St';

  it('starts today’s job on the tap', () => {
    expect(startAheadWarning('2026-12-14T00:00:00.000Z', address, '2026-12-14')).toBeNull();
  });

  it('starts a job still open from an earlier day on the tap', () => {
    // Listed on top of today's on purpose; finishing it late is ordinary.
    expect(startAheadWarning('2026-12-11T00:00:00.000Z', address, '2026-12-14')).toBeNull();
  });

  it('asks first on a job booked for a later day, naming the day and the address', () => {
    const warning = startAheadWarning('2026-12-24T00:00:00.000Z', address, '2026-12-14');
    expect(warning?.title).toBe('This job is booked for Thu, Dec 24');
    expect(warning?.message).toContain(`Start it only if you are at ${address} today.`);
    expect(warning?.message).toContain('call the office');
  });

  it('says tomorrow for tomorrow', () => {
    expect(startAheadWarning('2026-12-15T00:00:00.000Z', address, '2026-12-14')?.title).toBe(
      'This job is booked for tomorrow',
    );
  });

  it('reads the booked day as a date and today in Texas, so the evening before is not "today"', () => {
    // 9 p.m. in Texas on Dec 14 is already Dec 15 in UTC: the Dec 15 job is still tomorrow.
    const today = texasToday(new Date('2026-12-15T03:00:00.000Z'));
    expect(today).toBe('2026-12-14');
    expect(startAheadWarning('2026-12-15T00:00:00.000Z', address, today)?.title).toBe('This job is booked for tomorrow');
  });

  it('names the year when the job is in another one', () => {
    expect(startAheadWarning('2027-01-04T00:00:00.000Z', address, '2026-12-30')?.title).toBe(
      'This job is booked for Mon, Jan 4, 2027',
    );
  });
});
