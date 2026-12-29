import type { StartCheckJob } from '../src/utils/start-elsewhere';

/**
 * What a press of Start job does with the two checks: it starts on the tap
 * unless the job looks like the wrong one, it never waits on the GPS, and
 * nothing about the check can keep a job from starting.
 */
const mockAlert = jest.fn();
const mockPermission = jest.fn();
const mockLastKnown = jest.fn();

jest.mock('react-native', () => ({ Alert: { alert: (...args: unknown[]) => mockAlert(...args) } }));
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: () => mockPermission(),
  getLastKnownPositionAsync: (options: unknown) => mockLastKnown(options),
}));

// After the mocks: the module reads them as it loads.
// eslint-disable-next-line import/first
import { askBeforeStart, PLACE_WAIT_MS } from '../src/features/ask-before-start';

const job = (id: string, latitude: number, day = '2026-12-29'): StartCheckJob => ({
  id,
  scheduledAt: `${day}T00:00:00.000Z`,
  status: 'SCHEDULED',
  property: {
    id: `property-${id}`,
    address: `${id} Example St`,
    cityStateZip: 'Houston, TX 77000',
    imageTone: 'navy',
    latitude,
    longitude: -95.37,
  },
});

// About 110 m apart.
const first = job('100', 29.76);
const second = job('200', 29.761);
const atFirst = { coords: { latitude: 29.76, longitude: -95.37, accuracy: 5 } };

const settle = () => jest.advanceTimersByTimeAsync(0);
type Choice = { text: string; onPress?: () => void };
const choices = () => mockAlert.mock.calls[0]![2] as Choice[];

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-29T16:00:00.000Z') });
  mockAlert.mockReset();
  mockPermission.mockReset().mockResolvedValue({ granted: true });
  mockLastKnown.mockReset().mockResolvedValue(atFirst);
});
afterEach(() => jest.useRealTimers());

describe('a press of Start job', () => {
  it('asks first at another of today’s jobs, and Start anyway starts it', async () => {
    const start = jest.fn();
    askBeforeStart(second, [first, second], start);
    await settle();
    expect(start).not.toHaveBeenCalled();
    expect(mockAlert).toHaveBeenCalledTimes(1);
    expect(mockAlert.mock.calls[0]![0]).toBe('You may be at another job');
    expect(choices().map((choice) => choice.text)).toEqual(['Not this job', 'Start anyway']);
    expect(choices()[0]!.onPress).toBeUndefined();
    choices()[1]!.onPress!();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('starts the job the phone is at without a word', async () => {
    const start = jest.fn();
    askBeforeStart(first, [first, second], start);
    await settle();
    expect(start).toHaveBeenCalledTimes(1);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it('starts at once, asking the phone for nothing, when there is no other job today', () => {
    const start = jest.fn();
    askBeforeStart(second, [second, job('300', 29.76, '2026-12-30')], start);
    askBeforeStart(second, [], start);
    expect(start).toHaveBeenCalledTimes(2);
    expect(mockPermission).not.toHaveBeenCalled();
  });

  it('takes only a position from the last few minutes, and starts when there is none', async () => {
    mockLastKnown.mockResolvedValue(null);
    const start = jest.fn();
    askBeforeStart(second, [first, second], start);
    await settle();
    expect(mockLastKnown).toHaveBeenCalledWith({ maxAge: 5 * 60_000 });
    expect(start).toHaveBeenCalledTimes(1);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it('starts when location is not allowed, or cannot be read', async () => {
    const start = jest.fn();
    mockPermission.mockResolvedValueOnce({ granted: false });
    askBeforeStart(second, [first, second], start);
    await settle();
    mockPermission.mockRejectedValueOnce(new Error('no location module'));
    askBeforeStart(second, [first, second], start);
    await settle();
    expect(start).toHaveBeenCalledTimes(2);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it('starts anyway when the phone does not answer in a moment, and a late answer changes nothing', async () => {
    let answer: (fix: unknown) => void = () => undefined;
    mockLastKnown.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const start = jest.fn();
    askBeforeStart(second, [first, second], start);
    await jest.advanceTimersByTimeAsync(PLACE_WAIT_MS - 1);
    expect(start).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(start).toHaveBeenCalledTimes(1);
    answer(atFirst);
    await settle();
    expect(start).toHaveBeenCalledTimes(1);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it('takes a double tap as one press', async () => {
    const start = jest.fn();
    askBeforeStart(first, [first, second], start);
    askBeforeStart(first, [first, second], start);
    await settle();
    expect(start).toHaveBeenCalledTimes(1);
    // And the next press is looked at again.
    askBeforeStart(second, [first, second], start);
    await settle();
    expect(mockAlert).toHaveBeenCalledTimes(1);
  });

  it('asks once about a job booked for a later day, without asking the phone where it is', () => {
    const start = jest.fn();
    askBeforeStart(job('200', 29.761, '2026-12-30'), [first, second], start);
    expect(mockAlert).toHaveBeenCalledTimes(1);
    expect(mockAlert.mock.calls[0]![0]).toBe('This job is booked for tomorrow');
    expect(mockPermission).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
});
