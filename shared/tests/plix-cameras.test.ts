import { describe, expect, it } from 'vitest';

import {
  MACHINE_FORBIDDEN_PERMISSIONS,
  cameraAgainstTimesheet,
  cameraHeardRecently,
  isMachineGrantablePermission,
  shiftCountedTo,
  shiftEndIsCertain,
  shiftMinutes,
  shiftStartIsCertain,
  technicianLike,
  technicianNamed,
} from '../src/index.js';

/** A Texas winter time on an invented day: "7:56" is 13:56 UTC. */
const at = (time: string, seconds = 0) => {
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  return new Date(Date.UTC(2026, 11, 29, hour + 6, minute, seconds)).toISOString();
};
/** A shift seen to end within a minute of when the camera was last on. */
const shift = (from: string, to: string) => ({
  startedAt: at(from),
  startedAfter: at(from),
  lastOnAt: at(to),
  endedAt: at(to, 40),
});

describe('a camera shift and how far it is counted', () => {
  it('counts to its end when the end was seen within a few minutes', () => {
    const seen = shift('8:36', '14:48');
    expect(shiftEndIsCertain(seen)).toBe(true);
    expect(shiftCountedTo(seen)).toBe(seen.endedAt);
    expect(shiftMinutes(seen)).toBe(372);
  });

  it('counts to the last time it was known to be on when nobody could be asked for a while', () => {
    const lost = { ...shift('9:00', '13:05'), endedAt: at('13:39') };
    expect(shiftEndIsCertain(lost)).toBe(false);
    expect(shiftMinutes(lost)).toBe(245);
  });

  it('counts an open shift to the last time the camera was heard, not to now', () => {
    expect(shiftMinutes({ startedAt: at('8:30'), lastOnAt: at('12:47'), endedAt: null })).toBe(257);
  });

  it('does not claim to know a start it only came upon', () => {
    expect(shiftStartIsCertain({ startedAt: at('8:02'), startedAfter: at('8:01') })).toBe(true);
    expect(shiftStartIsCertain({ startedAt: at('8:02'), startedAfter: at('7:10') })).toBe(false);
    expect(shiftStartIsCertain({ startedAt: at('8:02'), startedAfter: null })).toBe(false);
  });

  it('believes a camera for half an hour after it was last heard', () => {
    expect(cameraHeardRecently(at('12:47'), new Date(at('13:17')))).toBe(true);
    expect(cameraHeardRecently(at('12:47'), new Date(at('13:18')))).toBe(false);
    expect(cameraHeardRecently(null, new Date(at('13:18')))).toBe(false);
  });
});

describe('the camera beside the timesheet', () => {
  // The four days drawn on the approved canvas.
  it('says how much of a longer camera day was before the first property and after the last', () => {
    const day = cameraAgainstTimesheet([shift('7:56', '16:25')], { from: at('8:14'), to: at('16:04'), seconds: 470 * 60 });
    expect(day).toMatchObject({ difference: 39, before: 18, after: 21, breaks: 0, other: 0, apart: true });
  });

  it('takes a break between two shifts off the camera, and says it', () => {
    const day = cameraAgainstTimesheet([shift('12:34', '16:24'), shift('7:51', '11:58')], {
      from: at('7:59'),
      to: at('16:21'),
      seconds: 502 * 60,
    });
    expect(day.camera).toMatchObject({ from: at('7:51'), minutes: 477 });
    expect(day).toMatchObject({ difference: -25, before: 8, after: 3, breaks: 36, other: 0, apart: true });
  });

  it('is not far apart at a quarter of an hour or less', () => {
    const sheet = { from: at('8:41'), to: at('14:46'), seconds: 365 * 60 };
    expect(cameraAgainstTimesheet([shift('8:36', '14:48')], sheet)).toMatchObject({ difference: 7, apart: false });
    expect(cameraAgainstTimesheet([shift('8:26', '14:46')], sheet)).toMatchObject({ difference: 15, apart: false });
    expect(cameraAgainstTimesheet([shift('8:25', '14:46')], sheet)).toMatchObject({ difference: 16, apart: true });
  });

  it('keeps the parts adding up to the difference when the timesheet rounds its seconds', () => {
    const day = cameraAgainstTimesheet([shift('8:36', '14:48')], { from: at('8:41', 50), to: at('14:46', 5), seconds: 364 * 60 + 15 });
    expect(day.before + day.after - day.breaks + day.other).toBe(day.difference);
    expect(day.other).toBe(0);
  });

  it('says a difference its times do not explain, as when somebody corrected the hours', () => {
    const day = cameraAgainstTimesheet([shift('8:00', '16:00')], { from: at('8:00'), to: at('16:00'), seconds: 420 * 60 });
    expect(day).toMatchObject({ difference: 60, before: 0, after: 0, breaks: 0, other: 60 });
  });

  it('does not call a day far apart while the camera is still on', () => {
    const open = { startedAt: at('8:02'), lastOnAt: at('13:42'), endedAt: null };
    expect(cameraAgainstTimesheet([open], { from: at('8:14'), to: at('12:00'), seconds: 226 * 60 })).toMatchObject({
      stillOn: true,
      apart: false,
      difference: 114,
    });
  });

  it('counts two cameras worn at once only once', () => {
    expect(cameraAgainstTimesheet([shift('8:00', '12:00'), shift('9:00', '13:00')], null).camera?.minutes).toBe(300);
  });

  it('has no difference without both sides', () => {
    expect(cameraAgainstTimesheet([], { from: at('9:20'), to: at('14:30'), seconds: 310 * 60 })).toMatchObject({ camera: null, difference: null, apart: false });
    expect(cameraAgainstTimesheet([shift('9:00', '10:00')], null)).toMatchObject({ timesheet: null, difference: null, apart: false });
    expect(cameraAgainstTimesheet([], null)).toMatchObject({ camera: null, timesheet: null });
  });
});

describe('whose camera it is', () => {
  const crew = [
    { id: 'dana', name: 'Dana Whitfield' },
    { id: 'kyle', name: 'Kyle Hart' },
    { id: 'marco', name: 'Marco Reyes' },
  ];

  it('knows the same name however Plix writes it', () => {
    expect(technicianNamed('Kyle_Hart', crew)?.id).toBe('kyle');
    expect(technicianNamed('  kyle   HART ', crew)?.id).toBe('kyle');
  });

  it('never settles a shortened name by itself, and offers the one it fits', () => {
    expect(technicianNamed('D Whitfield', crew)).toBeNull();
    expect(technicianLike('D Whitfield', crew)?.id).toBe('dana');
    expect(technicianLike('D. Whitfield', crew)?.id).toBe('dana');
    expect(technicianLike('Marco', crew)?.id).toBe('marco');
  });

  it('offers nobody when two fit, or none', () => {
    const two = [...crew, { id: 'dan', name: 'Dan Whitfield' }];
    expect(technicianLike('D Whitfield', two)).toBeNull();
    expect(technicianNamed('Kyle Hart', [...crew, { id: 'other', name: 'kyle hart' }])).toBeNull();
    expect(technicianLike('Front desk', crew)).toBeNull();
    expect(technicianLike(null, crew)).toBeNull();
    expect(technicianNamed('  ', crew)).toBeNull();
  });
});

describe('who may watch', () => {
  it('never lets a stored key watch a person or end their shift', () => {
    expect(MACHINE_FORBIDDEN_PERMISSIONS).toEqual(expect.arrayContaining(['cameras:watch', 'cameras:control']));
    expect(isMachineGrantablePermission('cameras:read')).toBe(true);
  });
});
