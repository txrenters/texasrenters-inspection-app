import { describe, expect, it } from 'vitest';

import {
  attentionOf,
  daylessInJobber,
  quarterOf,
  recentQuarters,
  attentionText,
  bookedInWords,
  dayClock,
  dayStartName,
  formatClock,
  formatMinutes,
  formatShortDay,
  latestStartFor,
  leaveAt,
  limitState,
  offDateInWords,
  parseCsv,
  planStartShortcuts,
  planStartText,
  quarterChoices,
  readOfficeSheet,
  whyNoDay,
} from './planning';

describe('a planned day as a clock', () => {
  it('starts at nine, and adds each drive and each visit in turn', () => {
    const clock = dayClock([
      { onSiteMinutes: 30, driveSecondsForecast: null },
      { onSiteMinutes: 45, driveSecondsForecast: 12 * 60 },
      { onSiteMinutes: 30, driveSecondsForecast: 8 * 60 + 20 },
    ]);

    expect(clock.map((stop) => [formatClock(stop.arrives), formatClock(stop.leaves), stop.driveMinutes])).toEqual([
      ['9:00 AM', '9:30 AM', 0],
      ['9:42 AM', '10:27 AM', 12],
      ['10:35 AM', '11:05 AM', 8],
    ]);
  });

  /** The clock starts at the first job at nine; the drive from the office comes before it (`leaveAt`). */
  it('starts the clock at the first stop, whatever the drive to it', () => {
    expect(dayClock([{ onSiteMinutes: 30, driveSecondsForecast: 3600 }])[0]).toMatchObject({ arrives: 540, driveMinutes: 0 });
  });
});

describe('writing times', () => {
  it('writes a clock time the way the office reads one', () => {
    expect(formatClock(0)).toBe('12:00 AM');
    expect(formatClock(12 * 60 + 5)).toBe('12:05 PM');
    expect(formatClock(15 * 60 + 30)).toBe('3:30 PM');
  });

  it('writes a length in hours and minutes', () => {
    expect(formatMinutes(45)).toBe('45 min');
    expect(formatMinutes(360)).toBe('6 hr');
    expect(formatMinutes(330)).toBe('5 hr 30 min');
  });

  it('writes a calendar date as its month and day, whatever the time zone', () => {
    expect(formatShortDay('2026-10-12')).toBe('Oct 12');
    expect(formatShortDay('2026-12-25')).toBe('Dec 25');
  });

  it('says when to leave: the drive from the office before the first job at nine', () => {
    expect(formatClock(leaveAt(9 * 60, 35 * 60 + 20))).toBe('8:25 AM');
    expect(formatClock(leaveAt(9 * 60, 0))).toBe('9:00 AM');
  });

  it('names where a day sets out from: the office, a home before 2026-10-22, or nowhere', () => {
    expect(dayStartName('OFFICE')).toBe('the office');
    expect(dayStartName('HOME')).toBe('home');
    expect(dayStartName('FIRST_STOP')).toBeNull();
  });
});

describe('a day against the office’s limits', () => {
  it('is over past the limit, near in its last tenth, and within otherwise', () => {
    expect(limitState(91, 90)).toBe('over');
    expect(limitState(90, 90)).toBe('near');
    expect(limitState(81, 90)).toBe('near');
    expect(limitState(60, 90)).toBe('within');
  });

  it('names the move-outs and move-ins on a day', () => {
    const outs = (count: number) => Array.from({ length: count }, () => ({ kind: 'MOVE_OUT' as const }));
    const ins = (count: number) => Array.from({ length: count }, () => ({ kind: 'MOVE_IN' as const }));

    expect(bookedInWords(outs(1))).toBe('a move-out');
    expect(bookedInWords([...outs(2), ...ins(1)])).toBe('2 move-outs and a move-in');
    expect(bookedInWords(ins(1), 'count')).toBe('1 move-in');
    expect(bookedInWords([...outs(1), ...ins(2)], 'bare')).toBe('move-out and 2 move-ins');
  });
});

/**
 * The office (2026-12-28), on two visits a quarter was published without a day
 * for: "I want to know ... why they became unscheduled during the publishing".
 */
describe('why a visit has no day', () => {
  const stop = (extra: Partial<Parameters<typeof whyNoDay>[0]> = {}) => ({
    status: 'UNSCHEDULED',
    scheduledOn: null,
    latitude: 29.76,
    longitude: -95.37,
    blockedCode: null,
    blockedMessage: null,
    ...extra,
  });
  const nowhere = { latitude: null, longitude: null };

  it('says nothing about a visit with a day, or one left out', () => {
    expect(whyNoDay(stop({ scheduledOn: '2026-10-01T00:00:00.000Z' }))).toBeNull();
    expect(whyNoDay(stop({ status: 'EXCLUDED' }))).toBeNull();
    expect(whyNoDay(stop({ status: 'PUBLISHED' }))).toBeNull();
  });

  it('says a property is not on the map, whether or not publishing kept the reason', () => {
    expect(whyNoDay(stop(nowhere))?.title).toBe('Not on the map');
    expect(whyNoDay(stop({ ...nowhere, status: 'BLOCKED', blockedCode: 'NO_COORDINATES', blockedMessage: 'x' }))?.title).toBe('Not on the map');
  });

  it('does not call a property missing from the map once its address is found', () => {
    expect(whyNoDay(stop({ blockedCode: 'NO_COORDINATES', blockedMessage: 'x' }))).toEqual({
      title: 'Was not on the map',
      detail: 'Its address has been found since the plan was built. Give it a day and a technician.',
    });
  });

  it('gives the build’s own reason, ahead of a missing place on the map', () => {
    expect(whyNoDay(stop({ blockedCode: 'NOT_PLACED', blockedMessage: 'Every day is full.' }))).toEqual({
      title: 'No day found for it',
      detail: 'Every day is full.',
    });
    expect(whyNoDay(stop({ ...nowhere, blockedCode: 'ZONE_EXCLUDED', blockedMessage: 'Left out.' }))?.title).toBe('Its zone was left out');
    expect(whyNoDay(stop({ status: 'FAILED', blockedMessage: 'Jobber refused it.' }))).toEqual({
      title: 'Publishing failed',
      detail: 'Jobber refused it.',
    });
  });

  it('says so when no reason was kept, rather than guessing one', () => {
    expect(whyNoDay(stop())?.title).toBe('No reason recorded');
    expect(whyNoDay(stop({ status: 'PLANNED' }))?.title).toBe('Not laid out yet');
  });

  it('says where Jobber has it', () => {
    expect(daylessInJobber({ status: 'UNSCHEDULED', jobberVisitId: 'visit-1' })).toBe('Unscheduled list');
    expect(daylessInJobber({ status: 'UNSCHEDULED', jobberVisitId: null })).toBe('On its way there');
    expect(daylessInJobber({ status: 'BLOCKED', jobberVisitId: null })).toBe('Not sent yet');
  });
});

/** The office (2026-09-19): "for the q4 we can start as early as september by asking that +-15 days". */
/**
 * The office (2026-09-20), beside Jobber's unscheduled appointments: "kaning
 * naka needs attention pwede nato ni ma latag tanan sa map para makita ni sila
 * asa dapita?" -- so what each one is waiting for has to be named.
 */
describe('what a visit is waiting for', () => {
  const stop = (extra: Partial<Parameters<typeof attentionOf>[0]> = {}) => ({
    status: 'PLANNED',
    unitResolution: 'NO_UNITS',
    scheduledOn: '2026-10-01T00:00:00.000Z',
    assignedTechnicianId: 'tech-1',
    inspectionTypeNeedsReview: false,
    ...extra,
  });

  it('names the day before the technician, and nothing for a visit that has both', () => {
    expect(attentionOf(stop())).toBeNull();
    expect(attentionOf(stop({ scheduledOn: null, assignedTechnicianId: null }))).toBe('NO_DAY');
    expect(attentionOf(stop({ assignedTechnicianId: null }))).toBe('NO_TECHNICIAN');
    expect(attentionOf(stop({ unitResolution: 'UNRESOLVED' }))).toBe('NEEDS_UNIT');
    expect(attentionOf(stop({ inspectionTypeNeedsReview: true }))).toBe('KIND_TO_CHECK');
    expect(attentionOf(stop({ status: 'FAILED' }))).toBe('FAILED');
  });

  it('leaves a published or excluded visit alone', () => {
    expect(attentionOf(stop({ status: 'PUBLISHED' }))).toBeNull();
    expect(attentionOf(stop({ status: 'EXCLUDED', scheduledOn: null, assignedTechnicianId: null }))).toBeNull();
  });

  it('says what each one is waiting for in the words the map uses', () => {
    expect(attentionText('NO_DAY')).toBe('No day yet');
    expect(attentionText('NO_TECHNICIAN')).toBe('No technician yet');
  });
});

describe('the first day of a plan', () => {
  const Q4 = { year: 2026, quarter: 4 as const };

  it('is offered at a click fifteen days early, on time, or fifteen days late', () => {
    expect(planStartShortcuts(Q4, '2026-09-10')).toEqual([
      { label: '15 days early', date: '2026-09-16' },
      { label: 'On time', date: '2026-10-01' },
      { label: '15 days late', date: '2026-10-16' },
    ]);
  });

  /** A day that has gone by is a day nobody can be sent out on. */
  it('is never offered on a day gone by: today stands in for the early one', () => {
    const labels = (today: string) => planStartShortcuts(Q4, today).map((shortcut) => `${shortcut.label} ${shortcut.date}`);

    expect(labels('2026-09-20')).toEqual(['Today 2026-09-20', 'On time 2026-10-01', '15 days late 2026-10-16']);
    expect(labels('2026-10-01')).toEqual(['Today 2026-10-01', '15 days late 2026-10-16']);
    expect(labels('2026-11-02')).toEqual(['Today 2026-11-02']);
  });

  /** The office's Q1 2027, 45 days for one technician, as the server's preview works it out. */
  it('can be no later than leaves every day a date', () => {
    const asked = { quarter: { year: 2027, quarter: 1 as const }, closedDays: [], from: '2026-12-18' };

    expect(latestStartFor(45, { ...asked, useMondays: false })).toBe('2027-01-13');
    expect(latestStartFor(45, { ...asked, useMondays: true })).toBe('2027-01-27');
    expect(latestStartFor(400, { ...asked, useMondays: true })).toBeNull();
  });

  it('says the first day in words', () => {
    expect(planStartText(Q4, null)).toBe("Oct 1, the quarter's first day");
    expect(planStartText(Q4, '2026-09-21T00:00:00.000Z')).toBe("Sep 21, 10 days before the quarter's first");
    expect(planStartText(Q4, '2026-10-02')).toBe("Oct 2, 1 day after the quarter's first");
  });
});

/**
 * The office (2026-09-21), looking for Q3's visits among 1,533 inspections:
 * "add a TBP filter add also the quarter tag and add a filter to it".
 */
describe('the quarter a visit belongs to', () => {
  it('reads a day in UTC, so a quarter boundary does not move with the reader', () => {
    expect(quarterOf('2026-09-30T23:00:00.000Z')).toBe('Q3 2026');
    expect(quarterOf('2026-10-01T00:00:00.000Z')).toBe('Q4 2026');
    expect(quarterOf(null)).toBe('');
  });

  /**
   * The office (2026-09-21): "Q4 2026 is not there". It was not, and 55 of its
   * visits were already booked -- a plan starts up to fifteen days before its
   * quarter, so the next one is real long before the calendar reaches it.
   */
  it('offers the quarter after this one, so a plan published early can be found', () => {
    const quarters = recentQuarters(new Date('2026-09-21T00:00:00.000Z'));

    expect(quarters[0]).toBe('Q4 2026');
    expect(quarters[1]).toBe('Q3 2026');
    expect(quarters.at(-1)).toBe('Q1 2025');
  });

  it('rolls into the next year from Q4', () => {
    expect(recentQuarters(new Date('2026-11-02T00:00:00.000Z'))[0]).toBe('Q1 2027');
  });
});

describe('the quarters a coordinator can open', () => {
  it('offers the coming quarter first, then this one, then every plan there is', () => {
    const choices = quarterChoices([{ quarterYear: 2026, quarterNumber: 2 }], new Date('2026-09-16T12:00:00Z'));

    expect(choices.map((choice) => choice.label)).toEqual(['Q4 2026', 'Q3 2026', 'Q2 2026']);
  });

  it('rolls into next year from Q4', () => {
    expect(quarterChoices([], new Date('2026-11-02T12:00:00Z'))[0]).toMatchObject({ key: '2027-1', label: 'Q1 2027' });
  });
});

describe('reading the office’s sheet', () => {
  it('keeps a quoted cell whole, commas, quotes and line breaks included', () => {
    expect(parseCsv('a,"b, c","say ""hi""","two\nlines"\r\nd,e,f,g')).toEqual([
      ['a', 'b, c', 'say "hi"', 'two\nlines'],
      ['d', 'e', 'f', 'g'],
    ]);
  });

  it('ignores the byte-order mark a spreadsheet saves', () => {
    expect(parseCsv(`${String.fromCharCode(0xfeff)}Job Title,Instruction`)[0]).toEqual(['Job Title', 'Instruction']);
  });

  /** The office's own Jobber import sheet, as it was handed over on 2026-09-16 (made-up rows). */
  it('reads the address, city, ZIP and Details from the office’s Jobber import sheet', () => {
    const sheet = [
      'Job Title,Instruction,Job Number,Client Name,Client Contact #,Client Email,Property Address,Street1,Street2,City,State,Zip',
      'Zone 1 - Q4 2026 Tenant Benefit Package,Filter Change: 20x25x1 + Pest Control + Occupied Inspection,,1 Any St,,,1 Any St,1 Any St,,Katy,Texas,77494-1234',
      '"Zone 2 - Q4 2026 Tenant Benefit Package","Filter Change: 16x25x1; 14x20x1 + Pest Control + Occupied Inspection (Basic Plan - Opted Out HVAC Plan)",,2 Elm St,,,2 Elm St,2 Elm St,,Cypress,Texas,77429',
      ',,,3 Oak St,,,3 Oak St,3 Oak St,,Cypress,Texas,',
    ].join('\r\n');

    const read = readOfficeSheet(sheet);

    expect(read.missing).toEqual([]);
    expect(read.skipped).toBe(1);
    expect(read.rows).toEqual([
      {
        address: '1 Any St',
        city: 'Katy',
        postalCode: '77494-1234',
        details: 'Filter Change: 20x25x1 + Pest Control + Occupied Inspection',
      },
      {
        address: '2 Elm St',
        city: 'Cypress',
        postalCode: '77429',
        details: 'Filter Change: 16x25x1; 14x20x1 + Pest Control + Occupied Inspection (Basic Plan - Opted Out HVAC Plan)',
      },
    ]);
  });

  it('says which columns a sheet is missing instead of importing nothing quietly', () => {
    expect(readOfficeSheet('Name,Notes\nA,B').missing).toEqual([
      'an address column (Street1)',
      'a Details column (Instruction)',
    ]);
  });
});

describe('groups a build could not put on the date chosen for them', () => {
  const group = (position: number, date: string | null) => ({ position, chosen: '2027-01-05', date });

  it('says where each went, or that it has no day', () => {
    expect(offDateInWords([group(4, '2027-01-06')])).toBe(' Not on the date chosen: group 4 (Jan 5) went to Jan 6.');
    expect(offDateInWords([group(4, null)])).toBe(' Not on the date chosen: group 4 (Jan 5) has no day.');
  });

  it('names three and counts the rest, and says nothing of none', () => {
    expect(offDateInWords([1, 2, 3, 4, 5].map((position) => group(position, null)))).toMatch(/group 3 \(Jan 5\) has no day; 2 more\.$/);
    expect(offDateInWords([])).toBe('');
  });
});
