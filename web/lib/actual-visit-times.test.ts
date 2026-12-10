import type { AssignedStop } from '@texasrenters/shared';
import { describe, expect, it } from 'vitest';

import { actualDayTotals, actualVisits } from './route-plan';

/**
 * A technician's day as the inspections recorded it.
 *
 * The office asked for the actual time of each visit -- Start in the app to
 * Submit -- and the actual drive between them, instead of the location trail's
 * estimate, which went quiet on 14 September and called ten visits "1 min
 * driving".
 */

const stop = (id: string, over: Partial<AssignedStop>): AssignedStop => ({
  inspectionId: id,
  buildingId: `building-${id}`,
  propertyName: `Property ${id}`,
  inspectionType: 'OCCUPIED',
  status: 'TECHNICIAN_SUBMITTED',
  finishedAt: null,
  ...over,
});

// Times in UTC; 14:00Z is 9:00 AM in Houston in September.
const oak = stop('oak', { propertyName: '4371 Pretend Oaks', startedAt: '2026-09-14T14:55:00Z', submittedAt: '2026-09-14T15:24:00Z' });
const testville = stop('testville', { propertyName: '1187 testville', startedAt: '2026-09-14T15:32:00Z', submittedAt: '2026-09-14T15:42:00Z' });

describe('the actual time of each visit', () => {
  it('is Start to Submit on site, and the drive from the previous submission', () => {
    const visits = actualVisits([testville, oak]);

    expect(visits.get('oak')).toMatchObject({ onSiteSeconds: 29 * 60, driveSeconds: null, inProgress: false });
    expect(visits.get('testville')).toEqual({
      startedAt: '2026-09-14T15:32:00Z',
      submittedAt: '2026-09-14T15:42:00Z',
      onSiteSeconds: 10 * 60,
      inProgress: false,
      // Submitted Pretend Oaks at 15:24, started testville at 15:32.
      driveSeconds: 8 * 60,
      fromPropertyName: '4371 Pretend Oaks',
    });
  });

  it('counts no drive between two inspections at the same property', () => {
    const tbp = stop('tbp', {
      buildingId: 'building-oak',
      startedAt: '2026-09-14T15:26:00Z',
      submittedAt: '2026-09-14T15:30:00Z',
    });
    const visits = actualVisits([oak, stop('oak', { ...oak, buildingId: 'building-oak' }), tbp]);
    expect(visits.get('tbp')?.driveSeconds).toBeNull();
  });

  it('counts no drive into a visit started before the previous one was submitted', () => {
    const early = stop('early', { startedAt: '2026-09-14T15:20:00Z', submittedAt: '2026-09-14T15:50:00Z' });
    expect(actualVisits([oak, early]).get('early')?.driveSeconds).toBeNull();
  });

  it('measures a visit still under way up to now', () => {
    const underway = stop('now', { status: 'IN_PROGRESS', startedAt: '2026-09-14T16:00:00Z', submittedAt: null });
    const visit = actualVisits([oak, testville, underway], Date.parse('2026-09-14T16:12:00Z')).get('now');
    expect(visit).toMatchObject({ inProgress: true, onSiteSeconds: 12 * 60, driveSeconds: 18 * 60 });
  });

  it('leaves out an inspection never started in the app', () => {
    // Closed in Jobber: there is no visit to time, and inventing one would be worse.
    expect(actualVisits([stop('jobber', { startedAt: null, submittedAt: null })]).size).toBe(0);
  });
});

describe('the day added up', () => {
  it('adds on site and driving across the visits', () => {
    expect(actualDayTotals(actualVisits([oak, testville]))).toEqual({
      visits: 2,
      submitted: 2,
      onSiteSeconds: 39 * 60,
      driveSeconds: 8 * 60,
      totalSeconds: 47 * 60,
    });
  });

  /** Production, 2026-12-10: two visits started at 9:56 read "1 h 04 on site" at 10:28. */
  it('counts a minute once when two visits were started over the same time', () => {
    const across = stop('across', { startedAt: '2026-09-14T14:55:00Z', submittedAt: null, status: 'IN_PROGRESS' });
    const here = stop('here', { startedAt: '2026-09-14T14:55:00Z', submittedAt: null, status: 'IN_PROGRESS' });

    expect(
      actualDayTotals(actualVisits([here, across], Date.parse('2026-09-14T15:27:00Z')))?.onSiteSeconds,
    ).toBe(32 * 60);
  });

  it('counts a visit begun before the last was handed in from where the last one ends', () => {
    // 9:55 to 10:24, and 10:15 to 10:45: 50 minutes, not 59.
    const overlapping = stop('late', { startedAt: '2026-09-14T15:15:00Z', submittedAt: '2026-09-14T15:45:00Z' });

    expect(actualDayTotals(actualVisits([oak, overlapping]))?.onSiteSeconds).toBe(50 * 60);
  });

  it('is absent when nothing was started in the app, so the trail can stand in', () => {
    expect(actualDayTotals(actualVisits([stop('jobber', {})]))).toBeNull();
  });
});

describe('a Start left behind (2026-12-10)', () => {
  // On production a Start at 9:56 never handed in counted 3 h 41 "on site so
  // far" after a work order 74 km away was completed in Jobber at 12:51.
  const NOW = Date.parse('2026-12-10T19:37:00Z');
  const leftOpen = stop('left', { status: 'IN_PROGRESS', startedAt: '2026-12-10T15:56:00Z' });
  const workOrder = stop('work-order', {
    propertyName: '10458 Example Ln',
    status: 'COMPLETED',
    finishedAt: '2026-12-10T18:51:00Z',
  });

  it('is not counted on to now once a visit at another property is finished after it', () => {
    const visits = actualVisits([leftOpen, workOrder], NOW);

    expect(visits.get('left')).toMatchObject({
      inProgress: true,
      onSiteSeconds: null,
      leftFor: { propertyName: '10458 Example Ln', finishedAt: '2026-12-10T18:51:00Z' },
    });
    expect(actualDayTotals(visits)?.onSiteSeconds).toBe(0);
  });

  it('is still counted when the visit finished since is at the same property', () => {
    const sameHouse = { ...workOrder, buildingId: leftOpen.buildingId };
    expect(actualVisits([leftOpen, sameHouse], NOW).get('left')).toMatchObject({
      onSiteSeconds: (3 * 60 + 41) * 60,
    });
  });

  it('is still counted when everything finished came before the Start', () => {
    const before = { ...workOrder, finishedAt: '2026-12-10T15:00:00Z' };
    const visit = actualVisits([leftOpen, before], NOW).get('left');
    expect(visit?.onSiteSeconds).toBe((3 * 60 + 41) * 60);
    expect(visit?.leftFor).toBeUndefined();
  });
});
