import { describe, expect, it } from 'vitest';

import {
  REPORT_TYPE,
  buildReportView,
  findingRestatesChecklist,
  restatesChecklist,
} from '../src/index.js';
import type { PublicInspectionReport } from '../src/index.js';

function report(overrides: Partial<PublicInspectionReport> = {}): PublicInspectionReport {
  return {
    brand: { name: 'TexasRenters.com' },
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
    },
    rooms: [],
    findings: [],
    photos: [],
    generatedAt: '2026-07-28T00:00:00.000Z',
    ...overrides,
  };
}

const ROOM = {
  id: 'area-1',
  name: 'Kitchen',
  floorName: 'Ground Floor',
  completionStatus: 'COMPLETED',
  skipReason: null,
  completedAt: '2026-07-23T17:00:00.000Z',
  // Required on the room, and empty here on purpose: these cases are about how
  // findings and photos group under a room, not about how a scored row prints.
  // The checklist has its own describe block below, which supplies its own rows.
  checklist: [],
};

const FINDING = {
  id: 'finding-1',
  roomId: 'area-1',
  roomName: 'Kitchen',
  title: 'Scuffed wall',
  description: 'Long scuff beside the window.',
  category: 'WALLS',
  severity: 'MEDIUM',
  comparisonResult: 'POSSIBLE_NEW_DAMAGE',
  baselineCondition: 'No damage at move-in.',
};

describe('inspection report view model', () => {
  it('groups photos and findings under their room and ranks findings by severity', () => {
    const view = buildReportView(
      report({
        rooms: [ROOM],
        findings: [
          { ...FINDING, id: 'low', severity: 'LOW' },
          { ...FINDING, id: 'high', severity: 'HIGH' },
          { ...FINDING, id: 'medium', severity: 'MEDIUM' },
        ],
        photos: [
          {
            id: 'photo-1',
            roomId: 'area-1',
            label: 'Wall',
            notes: null,
            capturedAt: '2026-07-23T16:12:17.000Z',
            captureTimeSource: 'DEVICE_CLOCK',
            width: 1200,
            height: 900,
            contentPath: '/api/v1/reports/tok/photos/photo-1',
          },
        ],
      }),
    );

    expect(view.rooms).toHaveLength(1);
    expect(view.rooms[0].findings.map((finding) => finding.id)).toEqual(['high', 'medium', 'low']);
    expect(view.rooms[0].photos[0].caption).toBe('Wall');
    // Texas time, to the second, with its zone -- not the UTC it used to print.
    expect(view.rooms[0].photos[0].stamp).toBe('Jul 23, 2026, 11:12:17 AM CDT');
    expect(view.rooms[0].hasEvidence).toBe(true);
    expect(view.summary.headline).toBe('3 findings across 1 room');
    expect(view.summary.severityCounts.map((entry) => entry.count)).toEqual([1, 1, 1]);
  });

  it('falls back to the room name when a finding points at a merged or renamed area', () => {
    const view = buildReportView(
      report({
        rooms: [ROOM],
        // roomId refers to an area that no longer exists after a merge.
        findings: [{ ...FINDING, roomId: 'area-removed' }],
      }),
    );

    expect(view.rooms[0].findings).toHaveLength(1);
    expect(view.otherFindings).toHaveLength(0);
  });

  it('surfaces rather than drops a finding whose room cannot be resolved at all', () => {
    const view = buildReportView(
      report({ rooms: [ROOM], findings: [{ ...FINDING, roomId: null, roomName: 'Demolished' }] }),
    );

    expect(view.rooms[0].findings).toHaveLength(0);
    expect(view.otherFindings.map((finding) => finding.roomName)).toEqual(['Demolished']);
    expect(view.allFindings).toHaveLength(1);
  });

  it('reads cleanly when nothing was found', () => {
    const view = buildReportView(report({ rooms: [ROOM] }));

    expect(view.summary.headline).toBe('No findings were confirmed during review');
    expect(view.rooms[0].hasEvidence).toBe(false);
    expect(view.title).toBe('318 Notional Harbor Ln');
    expect(view.dateLabel).toBe('Completed July 23, 2026');
    expect(view.inspectionLabel).toBe('Occupied inspection');
  });

  it('dates a visit finished in the evening by its Texas day, not the next', () => {
    // 8:30 PM on 23 July in Houston: the 24th in UTC.
    const view = buildReportView(
      report({
        inspection: {
          type: 'OCCUPIED',
          status: 'COMPLETED',
          scheduledAt: '2026-07-23T00:00:00.000Z',
          completedAt: '2026-07-24T01:30:00.000Z',
        },
        generatedAt: '2026-07-24T01:30:00.000Z',
      }),
    );

    expect(view.dateLabel).toBe('Completed July 23, 2026');
    expect(view.generatedLabel).toBe('July 23, 2026');
  });

  it("prints the office's date and title for the report in place of the completion day and the form's name", () => {
    // Completed the evening of the 15th; the office dates the report the 12th (2026-12-15).
    const view = buildReportView(
      report({
        inspection: {
          type: 'MOVE_OUT',
          status: 'COMPLETED',
          scheduledAt: '2026-12-15T00:00:00.000Z',
          completedAt: '2026-12-16T01:30:00.000Z',
          reportDate: '2026-12-12',
          templateLabel: 'Move-out re-walk',
        },
      }),
    );

    expect(view.dateLabel).toBe('Completed December 12, 2026');
    expect(view.templateLabel).toBe('Move-out re-walk');
  });

  it('words comparison verdicts for a homeowner instead of echoing the enum', () => {
    const view = buildReportView(report({ rooms: [ROOM], findings: [FINDING] }));

    expect(view.allFindings[0].comparisonLabel).toBe('Possible new damage');
    expect(view.allFindings[0].severityLabel).toBe('Moderate');
  });
});

/**
 * The comment column of the condition table.
 *
 * The vocabularies on the two sides never match: an administrator writes the
 * checklist ("Floor and coverings", "Smoke alarms") and the AI categorises its
 * findings from the technician's narration ("Flooring", "Smoke alarm"). These
 * cover the pairings a real two-room report produced, where matching the two
 * labels for equality left five of six failed rows printing a bare N.
 *
 * Since 2026-10-07 a comment is a finding's title -- short, as the office asked
 * -- and it comes from every finding the office has not rejected, confirmed or
 * not (`checklistNotes`): 10830 Harston Dr printed no comment at all while its
 * 227 findings waited to be confirmed.
 */
describe('what a room needs, in the Comments column', () => {
  // The maintenance team, 2026-10-08: the summary "fits on the last column".
  const DOOR = { id: 'item-door', label: 'Doors and locks', isClean: false, isUndamaged: false, isWorking: true, comment: null };
  const WALLS = { id: 'item-walls', label: 'Walls and ceilings', isClean: true, isUndamaged: false, isWorking: true, comment: 'Tenant painted one wall' };
  const summarized = (actions: NonNullable<PublicInspectionReport['rooms'][number]['actions']>) =>
    buildReportView(
      report({
        rooms: [{ ...ROOM, checklist: [DOOR, WALLS], actions }],
        checklistNotes: [{ roomId: 'area-1', roomName: 'Kitchen', category: 'Doors', title: 'Door: scratches by the handle' }],
      }),
    ).rooms[0];

  it('prints each action beside the item it is about, after the reviewer’s own comment', () => {
    const room = summarized([
      { heading: 'Repairs / Maintenance', items: [{ text: 'Wipe down the door completely', details: [], itemId: 'item-door' }] },
      { heading: 'Painting', items: [{ text: 'Apply touch-up paint to walls 3 and 4', details: [], itemId: 'item-walls' }] },
    ]);

    expect(room.checklist.map((row) => [row.label, row.comment, row.actions])).toEqual([
      // A summarized room says what each item needs; the findings' titles are not added.
      ['Doors and locks', '', ['Wipe down the door completely']],
      ['Walls and ceilings', 'Tenant painted one wall', ['Apply touch-up paint to walls 3 and 4']],
    ]);
  });

  it('puts what is about none of the items -- or about one gone from the checklist -- on an Other row, last', () => {
    const room = summarized([
      {
        heading: 'Cleaning',
        items: [
          { text: 'Remove items left behind', details: [], itemId: null },
          { text: 'Clean the old shelf', details: [], itemId: 'item-archived' },
        ],
      },
    ]);

    expect(room.checklist.at(-1)).toMatchObject({
      label: 'Other',
      clean: '',
      undamaged: '',
      working: '',
      actions: ['Remove items left behind', 'Clean the old shelf'],
    });
    expect(room.checklist).toHaveLength(3);
  });

  it('keeps the findings’ titles for a room with no current summary', () => {
    const room = buildReportView(
      report({
        rooms: [{ ...ROOM, checklist: [DOOR] }],
        checklistNotes: [{ roomId: 'area-1', roomName: 'Kitchen', category: 'Doors', title: 'Door: scratches by the handle' }],
      }),
    ).rooms[0];

    expect(room.checklist[0]).toMatchObject({ comment: 'Door: scratches by the handle', actions: [] });
    expect(room.checklist).toHaveLength(1);
  });

  it('adds no Other row when everything has its item, and none for a summary that needs nothing', () => {
    expect(summarized([]).checklist).toHaveLength(2);
    expect(summarized([]).checklist.every((row) => row.actions.length === 0)).toBe(true);
  });
});

/**
 * A move-in report says what the inspector found in good order as well as
 * what needs doing (the office, 2026-11-19: the report was "all damages" for a
 * house that is move-in ready).
 */
describe('the closing note of a move-in, which lists no work', () => {
  it('says the comments are what is in good order, and names no repairs, painting or cleaning', () => {
    const view = buildReportView(
      report({
        inspection: { ...report().inspection, type: 'MOVE_IN' },
        rooms: [
          {
            ...ROOM,
            checklist: [{ id: 'item-walls', label: 'Walls and ceilings', isClean: true, isUndamaged: true, isWorking: true, comment: null }],
            actions: [],
            observations: [{ text: 'Walls look good', itemId: 'item-walls' }],
          },
        ],
      }),
    );

    expect(view.disclaimer).toContain('-- what the inspector said is in good order --');
    expect(view.disclaimer).not.toContain('what needs doing');
    expect(view.disclaimer).not.toContain('repairs, painting');
    expect(view.disclaimer).toContain('does not by itself authorize charges');
  });

  it('is unchanged on a move-out', () => {
    const view = buildReportView(report({ inspection: { ...report().inspection, type: 'MOVE_OUT' } }));
    expect(view.disclaimer).toContain('the repairs, painting and cleaning listed');
  });
});

describe('what is in good order, on a move-in', () => {
  const FLOOR = { id: 'item-floor', label: 'Floor and coverings', isClean: true, isUndamaged: true, isWorking: true, comment: null };
  const WALLS = { id: 'item-walls', label: 'Walls and ceilings', isClean: true, isUndamaged: false, isWorking: true, comment: null };
  const LIGHTS = { id: 'item-lights', label: 'Lights and power points', isClean: null, isUndamaged: null, isWorking: null, comment: null };
  const observed = (
    observations: NonNullable<PublicInspectionReport['rooms'][number]['observations']>,
    actions: NonNullable<PublicInspectionReport['rooms'][number]['actions']> = [],
  ) =>
    buildReportView(report({ rooms: [{ ...ROOM, checklist: [FLOOR, WALLS, LIGHTS], actions, observations }] }));

  it('prints it beside the item it is about, before what the item needs', () => {
    const view = observed(
      [
        { text: 'Carpet is in good shape', itemId: 'item-floor' },
        { text: 'Fan looks good', itemId: 'item-lights' },
      ],
      [{ heading: 'Cleaning', items: [{ text: 'Vacuum the stairs landing', details: [], itemId: 'item-floor' }] }],
    );

    expect(view.rooms[0].checklist.map((row) => [row.label, row.observations, row.actions])).toEqual([
      ['Floor and coverings', ['Carpet is in good shape'], ['Vacuum the stairs landing']],
      ['Walls and ceilings', [], []],
      // Unscored, and the cells stay blank: the words are the inspector's, not a verdict.
      ['Lights and power points', ['Fan looks good'], []],
    ]);
    expect(view.rooms[0].checklist[2]).toMatchObject({ clean: '', undamaged: '', working: '' });
    expect(view.disclaimer).toContain('what the inspector said is in good order, and what needs doing');
  });

  it('never prints it beside a row scored N, where it would read as taking the N back', () => {
    const view = observed(
      [{ text: 'Walls are good', itemId: 'item-walls' }],
      [{ heading: 'Painting', items: [{ text: 'Apply touch-up paint to the ceiling stain', details: [], itemId: 'item-walls' }] }],
    );

    // The defect is printed as before; the N and what it needs are untouched.
    expect(view.rooms[0].checklist[1]).toMatchObject({
      undamaged: 'N',
      observations: [],
      actions: ['Apply touch-up paint to the ceiling stain'],
    });
  });

  it('puts what is about none of the items on the Other row, with what that row needs', () => {
    const view = observed(
      [
        { text: 'Fireplace is good', itemId: null },
        { text: 'Closet looks good', itemId: 'item-archived' },
      ],
      [{ heading: 'Repairs / Maintenance', items: [{ text: 'Repaint the desk fully', details: [], itemId: null }] }],
    );

    expect(view.rooms[0].checklist.at(-1)).toMatchObject({
      label: 'Other',
      clean: '',
      undamaged: '',
      working: '',
      observations: ['Fireplace is good', 'Closet looks good'],
      actions: ['Repaint the desk fully'],
    });
    expect(view.rooms[0].checklist).toHaveLength(4);
  });

  it('adds an Other row for what is in good order alone', () => {
    const view = observed([{ text: 'Everything appears in good condition', itemId: null }]);

    expect(view.rooms[0].checklist.at(-1)).toMatchObject({
      label: 'Other',
      observations: ['Everything appears in good condition'],
      actions: [],
    });
  });

  it('prints as before for a report that has none: every other inspection, or an older summary', () => {
    const view = buildReportView(report({ rooms: [{ ...ROOM, checklist: [FLOOR, WALLS], actions: [] }] }));

    expect(view.rooms[0].checklist.map((row) => row.observations)).toEqual([[], []]);
    expect(view.rooms[0].checklist).toHaveLength(2);
    expect(view.disclaimer).not.toContain('in good order');
  });
});

/**
 * What the walkthrough found that the office marked repaired since (2026-11-21):
 * the report says it was repaired, on that date, never that it is needed.
 */
describe('what was repaired after the walkthrough', () => {
  const FAN = { id: 'item-lights', label: 'Lights and power points', isClean: true, isUndamaged: true, isWorking: true, comment: null };
  const WALLS = { id: 'item-walls', label: 'Walls and ceilings', isClean: true, isUndamaged: false, isWorking: true, comment: null };
  const viewWith = (actions: NonNullable<PublicInspectionReport['rooms'][number]['actions']>) =>
    buildReportView(report({ rooms: [{ ...ROOM, checklist: [FAN, WALLS], actions }] }));

  it('prints the repair and its date on its row, and not what was needed', () => {
    const view = viewWith([
      {
        heading: 'Repairs / Maintenance',
        items: [
          { text: 'Balance the ceiling fan', details: [], itemId: 'item-lights', repairedAt: '2026-11-20T20:00:00.000Z' },
          { text: 'Tighten the fan canopy', details: [], itemId: 'item-lights', repairedAt: '2026-11-21T15:00:00.000Z' },
          { text: 'Apply touch-up paint to the ceiling stain', details: [], itemId: 'item-walls' },
        ],
      },
    ]);

    const [fan, walls] = view.rooms[0].checklist;
    // The latest of the row's repairs, in Texas time.
    expect(fan).toMatchObject({ actions: [], repaired: 'Repaired after the walkthrough (November 21, 2026)' });
    // Still needed: printed as before.
    expect(walls).toMatchObject({ actions: ['Apply touch-up paint to the ceiling stain'], repaired: '' });
    expect(view.disclaimer).toContain('the office recorded the repair on the date shown');
  });

  it('puts a repair about none of the items on the Other row', () => {
    const view = viewWith([
      { heading: 'Cleaning', items: [{ text: 'Remove the trash', details: [], itemId: null, repairedAt: '2026-11-21T15:00:00.000Z' }] },
    ]);

    expect(view.rooms[0].checklist.at(-1)).toMatchObject({
      label: 'Other',
      actions: [],
      repaired: 'Repaired after the walkthrough (November 21, 2026)',
    });
  });

  it('says nothing of repairs on a report that has none', () => {
    const view = viewWith([{ heading: 'Painting', items: [{ text: 'Repaint wall 4', details: [], itemId: 'item-walls' }] }]);

    expect(view.rooms[0].checklist.every((row) => row.repaired === '')).toBe(true);
    expect(view.disclaimer).not.toContain('repaired after the walkthrough');
  });
});

describe('explaining a failed checklist row', () => {
  type Note = { category: string; title: string };

  function rowFor(
    item: { label: string; keywords?: string[]; isClean?: boolean | null; comment?: string },
    notes: Note[],
    via: 'notes' | 'findings' = 'notes',
  ) {
    const sources = notes.map((note, index) => ({ ...FINDING, id: `finding-${index}`, ...note }));
    const view = buildReportView(
      report({
        rooms: [
          {
            ...ROOM,
            checklist: [
              {
                id: 'item-1',
                label: item.label,
                keywords: item.keywords,
                comment: item.comment,
                isClean: item.isClean ?? false,
                isUndamaged: true,
                isWorking: true,
              },
            ],
          },
        ],
        ...(via === 'notes'
          ? {
              checklistNotes: sources.map(({ roomId, roomName, category, title }) => ({
                roomId,
                roomName,
                category,
                title,
              })),
            }
          : { findings: sources }),
      }),
    );
    return view.rooms[0].checklist[0];
  }

  it.each([
    ['Floor and coverings', ['floor', 'covering'], 'Flooring'],
    ['Walls and ceilings', ['wall', 'ceiling'], 'Walls'],
    ['Smoke alarms', ['smoke', 'alarm'], 'Smoke alarm'],
    ['Doors and locks', ['door', 'lock'], 'Doors'],
    ['Lights and power points', ['light', 'power', 'point'], 'Lighting'],
  ])('explains %s from a finding filed under %s', (label, keywords, category) => {
    expect(rowFor({ label, keywords }, [{ category, title: 'Corner: chipped' }]).comment).toBe(
      'Corner: chipped',
    );
  });

  it('prints the title, short, never the description', () => {
    const row = rowFor({ label: 'Walls and ceilings', keywords: ['wall'] }, [
      { category: 'Walls', title: 'Entrance wall: several screw holes' },
    ]);

    expect(row.comment).toBe('Entrance wall: several screw holes');
    expect(row.comment).not.toContain(FINDING.description);
  });

  it('prints what the walkthrough found before anyone confirmed it', () => {
    // The findings section is the office's confirmed findings; the comments
    // are not held for them (2026-10-07).
    const view = buildReportView(
      report({
        rooms: [
          {
            ...ROOM,
            checklist: [
              { id: 'item-1', label: 'Walls and ceilings', keywords: ['wall'], isClean: true, isUndamaged: false, isWorking: true },
            ],
          },
        ],
        findings: [],
        checklistNotes: [{ roomId: 'area-1', roomName: 'Kitchen', category: 'Walls', title: 'Wall: two nail holes' }],
      }),
    );

    expect(view.rooms[0].checklist[0].comment).toBe('Wall: two nail holes');
    expect(view.rooms[0].findings).toHaveLength(0);
    expect(view.disclaimer).toContain('comments beside the checklist are drawn automatically');
  });

  it('leaves out a finding that only says the row’s N back', () => {
    // 10830 Harston Dr: "Walls and ceilings: not clean", "Lights and power
    // points: recorded damage" -- most of its 227 findings.
    const row = rowFor({ label: 'Walls and ceilings', keywords: ['wall', 'ceiling'] }, [
      { category: 'Walls', title: 'Walls and ceilings: not clean' },
      { category: 'Walls', title: 'Walls and ceilings: failed working check' },
      { category: 'Walls', title: 'Walls and ceilings: recorded damage, not working' },
      { category: 'Walls', title: 'Entrance wall: several screw holes' },
    ]);

    expect(row.comment).toBe('Entrance wall: several screw holes');
  });

  it.each([
    // The ways 10830 Harston Dr's findings said a row's N back (2026-10-07).
    ['Doors and locks', ['door', 'lock'], 'Kitchen door recorded as unclean', true],
    ['Dishwasher', ['dishwasher'], 'Dishwasher is damaged', true],
    ['Lawn and garden', ['lawn', 'garden'], 'Lawn and garden: damage recorded without details', true],
    ['Lights and power points', ['light', 'power'], 'Kitchen lights or power points not working', true],
    ['Floor and coverings', ['floor'], 'Kitchen-room floor recorded as not clean', true],
    ['Walls and ceilings', ['wall', 'ceiling'], 'Walls or ceiling: unspecified functional issue recorded', true],
    // And ones that say what is wrong.
    ['Doors and locks', ['door', 'lock'], 'Sliding door locking mechanism damaged', false],
    ['Walls and ceilings', ['wall', 'ceiling'], 'Kitchen wall has widespread grease stains', false],
    ['Smoke alarms', ['smoke', 'alarm'], 'Smoke alarm missing from office', false],
    ['Lights and power points', ['light', 'bulb'], 'Two bathroom light bulbs are not working', false],
  ])('on %s, "%s" says the row back: %s', (label, keywords, title, echo) => {
    expect(restatesChecklist(title, { label, keywords }, 'Kitchen')).toBe(echo);
  });

  it('carries what explains the row, up to three, not just the first', () => {
    const row = rowFor({ label: 'Walls and ceilings', keywords: ['wall', 'ceiling'] }, [
      { category: 'WALLS', title: 'Wall: multiple cracks' },
      { category: 'WALLS', title: 'Ceiling: water stain by the vent' },
      { category: 'WALLS', title: 'Wall: scuff by the door' },
      { category: 'WALLS', title: 'Wall: crayon marks' },
      // The same title twice is said once.
      { category: 'WALLS', title: 'Wall: multiple cracks' },
    ]);

    expect(row.comment).toBe('Wall: multiple cracks; Ceiling: water stain by the vent; Wall: scuff by the door');
  });

  it('cuts a long title at a word', () => {
    const row = rowFor({ label: 'Walls and ceilings', keywords: ['wall'] }, [
      {
        category: 'Walls',
        title:
          'Wall: long horizontal scrape running along the hallway from the bedroom door to the bathroom',
      },
    ]);

    expect(row.comment.length).toBeLessThanOrEqual(80);
    expect(row.comment).toMatch(/^Wall: long horizontal scrape .*…$/);
  });

  it('matches on the thing a title names, whatever its category', () => {
    const row = rowFor({ label: 'Lights and power points', keywords: ['light', 'outlet'] }, [
      { category: 'Electrical', title: 'Outlet cover: missing by the sink' },
    ]);

    expect(row.comment).toBe('Outlet cover: missing by the sink');
  });

  it('leads with the technician’s note and keeps the findings after it', () => {
    const row = rowFor(
      { label: 'Walls and ceilings', keywords: ['wall', 'ceiling'], comment: 'Tenant reported this on move-in day.' },
      [{ category: 'WALLS', title: 'Wall: multiple cracks' }],
    );

    expect(row.comment).toBe('Tenant reported this on move-in day. Wall: multiple cracks');
  });

  it('says nothing about a row that passed', () => {
    // A comment against an all-Y row reads as a defect that was never found.
    const row = rowFor({ label: 'Walls and ceilings', keywords: ['wall'], isClean: true }, [
      { category: 'WALLS', title: 'Wall: multiple cracks' },
    ]);

    expect(row.comment).toBe('');
  });

  it('does not attach a finding about something else in the room', () => {
    const row = rowFor({ label: 'Smoke alarms', keywords: ['smoke', 'alarm'] }, [
      { category: 'Flooring', title: 'Floor: stained by the sink' },
    ]);

    expect(row.comment).toBe('');
  });

  it('still matches on the label when the item carries no keywords', () => {
    const row = rowFor({ label: 'Smoke alarms' }, [{ category: 'Smoke alarm', title: 'Smoke alarm: missing' }]);

    expect(row.comment).toBe('Smoke alarm: missing');
  });

  it('reads the confirmed findings when a report carries no notes (an older backend)', () => {
    const row = rowFor(
      { label: 'Walls and ceilings', keywords: ['wall'] },
      [{ category: 'Walls', title: 'Wall: multiple cracks' }],
      'findings',
    );

    expect(row.comment).toBe('Wall: multiple cracks');
  });
});

describe('a finding that only says a checklist answer back', () => {
  const FLOOR = { label: 'Floor and coverings', keywords: ['floor', 'carpet', 'tile'] };

  it.each([
    // 20906 Greenfield Trl's move-out (2026-10-09): one per failed axis, on a
    // Kitchen row scored N, N, N, described the ways the analysis describes them.
    ['Kitchen floor or coverings are not clean', 'The technician recorded the kitchen floor and coverings as not clean.'],
    ['Kitchen floor or coverings are damaged', 'The checklist marks the floor or coverings as damaged; the narration does not describe the damage.'],
    ['Kitchen floor or covering component not working', 'The checklist records the floor component as not working; the narration does not specify which part or why.'],
    ['Kitchen floor recorded damaged', "The technician's assessment indicates the kitchen floor is damaged, but no specific damage was described."],
    ['Floor and coverings recorded damaged and not working', 'Recorded as damaged and not working during the walkthrough; no further details were given.'],
    ['Kitchen floor is not clean', 'The narration states the kitchen floor is not clean without identifying the location or extent.'],
  ])('"%s" is one', (title, description) => {
    expect(findingRestatesChecklist({ title, description }, FLOOR, 'Kitchen')).toBe(true);
  });

  it.each([
    // The work the floor needs, named.
    ['Kitchen floor needs sweeping, mopping and sanitizing', 'The technician says the kitchen floor is dirty.'],
    // A specific defect in the title.
    ['Kitchen floor: tile cracked by the dishwasher', 'The checklist marks the floor as damaged.'],
    // A title that only echoes, and a description that says what and where.
    ['Kitchen floor recorded damaged', 'Two deep gouges in the vinyl in front of the stove, each about three inches long.'],
    ['Kitchen floor is not clean', 'Grease and food debris along the base of the cabinets.'],
  ])('"%s" is not, because it says more', (title, description) => {
    expect(findingRestatesChecklist({ title, description }, FLOOR, 'Kitchen')).toBe(false);
  });

  it('is about the row it names, not another row in the room', () => {
    const finding = {
      title: 'Kitchen floor recorded damaged',
      description: 'The technician recorded the kitchen floor as damaged.',
    };

    expect(
      findingRestatesChecklist(finding, { label: 'Walls and ceilings', keywords: ['wall'] }, 'Kitchen'),
    ).toBe(false);
  });

  it('reads "component" as the row, on the report too', () => {
    expect(
      restatesChecklist('Kitchen floor or covering component not working', FLOOR, 'Kitchen'),
    ).toBe(true);
  });
});

/**
 * An occupied room answers two questions -- "Room condition", "Overall
 * condition" -- with one chosen option each, and all three axes null.
 *
 * The report used to print both rows with every cell empty, which read as a
 * room nobody assessed.
 */
describe('a checklist row answered with one choice', () => {
  const rowsFor = (checklist: PublicInspectionReport['rooms'][number]['checklist']) =>
    buildReportView(report({ rooms: [{ ...ROOM, checklist }] })).rooms[0].checklist;

  const answered = (textValue: string | null) => ({
    id: 'occ-1',
    label: 'Room condition',
    isClean: null,
    isUndamaged: null,
    isWorking: null,
    comment: null,
    responseType: 'CHOICE' as const,
    textValue,
  });

  it('prints the answer in place of the three verdicts', () => {
    expect(rowsFor([answered('Clean')])[0]).toMatchObject({
      kind: 'ANSWER',
      answer: 'Clean',
      clean: '',
      undamaged: '',
      working: '',
    });
  });

  it('prints nothing for a question left unanswered, rather than a guess', () => {
    expect(rowsFor([answered(null)])[0]).toMatchObject({ kind: 'ANSWER', answer: '' });
  });

  it('keeps a three-axis row as it was, including one from a report with no response type', () => {
    const [row] = rowsFor([
      { id: 'item-1', label: 'Walls', isClean: true, isUndamaged: false, isWorking: null },
    ]);
    expect(row).toMatchObject({ kind: 'AXES', answer: '' });
    expect(row.clean).not.toBe('');
  });
});

describe('the report’s type', () => {
  // The maintenance team, 2026-10-08: Arial, the web report and the PDF alike.
  // The office, 2026-10-28: 13.5 was too big, at least 2 px smaller -- 12 pt
  // is 16 px against 13.5's 18.
  it('is Arial first, at 12 pt', () => {
    expect(REPORT_TYPE.fontStack.startsWith('Arial,')).toBe(true);
    expect(REPORT_TYPE.bodyPt).toBe(12);
  });
});

/**
 * A walked room whose video is still on its way from the phone, or never came
 * (2026-11-14): printed as such, not as "Not inspected", and not counted as
 * inspected until its video is here.
 */
describe('a room whose video is away', () => {
  it('prints where its video is', () => {
    const view = buildReportView(
      report({
        rooms: [
          { ...ROOM, completionStatus: 'VIDEO_ARRIVING' },
          { ...ROOM, id: 'area-2', name: 'Garage', completionStatus: 'VIDEO_NEVER_ARRIVED' },
        ],
      }),
    );
    expect(view.rooms.map((room) => [room.statusLabel, room.inspected])).toEqual([
      ['Video still arriving', false],
      ['Video never arrived', false],
    ]);
  });
});

describe("a move-in's Needs review report", () => {
  const WALLS = { id: 'item-walls', label: 'Walls and ceilings', isClean: true, isUndamaged: false, isWorking: true, comment: 'Patch is visible' };
  const needsReview = (rooms: PublicInspectionReport['rooms']) =>
    buildReportView(
      report({
        variant: 'NEEDS_REVIEW',
        roomsWalked: 22,
        inspection: { ...report().inspection, type: 'MOVE_IN', templateLabel: 'Entry Inspection' },
        rooms,
      }),
    );

  it('says whose it is, names itself, and counts the areas to review', () => {
    const view = needsReview([
      {
        ...ROOM,
        checklist: [WALLS],
        actions: [{ heading: 'Repairs / Maintenance', items: [{ text: 'Patch the wall again', details: [], itemId: 'item-walls' }] }],
      },
    ]);

    expect(view.notice).toContain('For office review');
    expect(view.notice).toContain('not for owners or tenants');
    expect(view.templateLabel).toBe('Entry Inspection · Needs review');
    expect(view.roomsFact).toEqual({ label: 'Areas to review', value: '1 of 22' });
    expect(view.emptyNote).toBeNull();
    // The row prints its N, its comment and what the inspector said it needs.
    expect(view.rooms[0].checklist[0]).toMatchObject({
      undamaged: 'N',
      comment: 'Patch is visible',
      actions: ['Patch the wall again'],
    });
    expect(view.disclaimer).toContain('For office review');
    expect(view.disclaimer).toContain('not yet reviewed');
    expect(view.disclaimer).toContain('does not by itself authorize charges');
  });

  it('says so when nothing was flagged, rather than printing an empty page', () => {
    const view = needsReview([]);

    expect(view.roomsFact.value).toBe('0 of 22');
    expect(view.emptyNote).toContain('Nothing on this move-in was flagged for review');
  });

  it('leaves every other report as it was', () => {
    const view = buildReportView(report({ rooms: [{ ...ROOM, checklist: [WALLS] }] }));

    expect(view.notice).toBeNull();
    expect(view.emptyNote).toBeNull();
    expect(view.roomsFact).toEqual({ label: 'Rooms inspected', value: '1 of 1' });
    expect(view.templateLabel).not.toContain('Needs review');
  });
});
