import type { ChecklistItem, VisitChecklistFill, VisitNoteEntry } from '@texasrenters/shared';

import {
  answersOfDraft,
  checklistProgress,
  draftHasContent,
  draftOfAnswers,
  entryTime,
  leftToSend,
  newVisitNoteId,
  newVisitPhotoKey,
  suggestedStage,
  type DraftEntry,
} from '@/src/utils/visit-work';

/**
 * A work order's visit while it runs (the office, 2026-12-28): what is still
 * to send of a note and its photographs, which stage a photograph is offered
 * as, and a checklist's boxes as answers. Wording invented.
 */

const photo = (key: string, stage: 'BEFORE' | 'DURING' | 'AFTER' = 'DURING') => ({ uri: `file:///${key}.jpg`, idempotencyKey: key, stage });
const kept = (id: string, photos = 0, text = 'x'): VisitNoteEntry => ({
  id,
  text,
  createdAt: '2026-12-28T15:41:00.000Z',
  by: 'Earl Test',
  photos: Array.from({ length: photos }, (_, index) => ({ id: `${id}-p${index}`, stage: 'DURING' as const, createdAt: '2026-12-28T15:41:00.000Z' })),
});

describe("a note's id and a photograph's key", () => {
  it('is a v4 uuid, which is the only id the server takes for a note', () => {
    let seed = 0;
    const random = () => ((seed = (seed * 9301 + 49297) % 233280), seed / 233280);
    for (let index = 0; index < 50; index += 1)
      expect(newVisitNoteId(random)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newVisitNoteId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('is long enough for the server and differs from the one before', () => {
    const one = newVisitPhotoKey(1_000);
    expect(one.length).toBeGreaterThanOrEqual(8);
    expect(one.length).toBeLessThanOrEqual(100);
    expect(newVisitPhotoKey(1_000)).not.toBe(one);
  });
});

describe('what is left to send of a draft', () => {
  const draft: DraftEntry = { id: 'n1', text: 'Tap replaced', photos: [photo('a'), photo('b'), photo('c')] };

  it('is all of it when the server has none of it', () => {
    expect(leftToSend(draft, [])).toEqual({ note: true, photos: draft.photos });
  });

  it('is only the photographs the note does not hold yet, in the order taken', () => {
    expect(leftToSend(draft, [kept('n1', 1)])).toEqual({ note: false, photos: [photo('b'), photo('c')] });
    expect(leftToSend(draft, [kept('other', 3), kept('n1', 3)])).toEqual({ note: false, photos: [] });
  });

  it('is nothing for a draft that says and shows nothing', () => {
    expect(draftHasContent({ text: '   ', photos: [] })).toBe(false);
    expect(leftToSend({ id: 'n2', text: '  ', photos: [] }, [])).toEqual({ note: false, photos: [] });
  });
});

describe('the stage a new photograph is offered as', () => {
  it('is Before until the visit has a photograph, and During after', () => {
    expect(suggestedStage([])).toBe('BEFORE');
    expect(suggestedStage([kept('n1', 0)])).toBe('BEFORE');
    expect(suggestedStage([kept('n1', 1)])).toBe('DURING');
    // One taken and not sent yet counts: the second is not offered as Before too.
    expect(suggestedStage([], [{ id: 'n2', text: '', photos: [photo('a', 'BEFORE')] }])).toBe('DURING');
  });
});

describe('a checklist on the phone', () => {
  const line = (kind: ChecklistItem['kind'], label: string, options: string[] = []): ChecklistItem => ({ kind, label, options, required: false });
  const items = [
    line('SECTION', 'The work'),
    line('DROPDOWN', 'Outcome', ['Repaired', 'Needs a part']),
    line('SHORT_ANSWER', 'Time spent'),
    line('CHECKBOX', 'Tenant was home'),
    line('NUMBER', 'Filters changed'),
    line('DATE', 'Come back on'),
    line('IMAGES', 'Photos'),
    line('SIGNATURE', 'Tenant signs'),
  ];
  const fill = (answers: VisitChecklistFill['answers']): VisitChecklistFill => ({ checklist: { id: 'c1', name: 'Repair', items }, answers, savedAt: null, savedBy: null });

  it('counts what can be answered here, and what says something', () => {
    expect(checklistProgress(fill([]))).toEqual({ answered: 0, total: 5 });
    expect(
      checklistProgress(fill([{ index: 1, label: 'Outcome', value: 'Repaired' }, { index: 4, label: 'Filters changed', value: 0 }, { index: 2, label: 'Time spent', value: '  ' }])),
    ).toEqual({ answered: 2, total: 5 });
  });

  it('reads saved answers into its boxes and back out unchanged', () => {
    const saved = [
      { index: 1, label: 'Outcome', value: 'Repaired' },
      { index: 3, label: 'Tenant was home', value: true },
      { index: 4, label: 'Filters changed', value: 2 },
      { index: 5, label: 'Come back on', value: '2026-12-31' },
    ];
    const draft = draftOfAnswers(fill(saved));
    expect(draft).toEqual({ 1: 'Repaired', 3: true, 4: '2', 5: '2026-12-31' });
    expect(answersOfDraft(items, draft)).toEqual({ answers: saved, problem: null });
  });

  it('sends only what says something, and never a section, pictures or a signature', () => {
    const { answers } = answersOfDraft(items, { 0: 'x', 2: '  ', 3: false, 4: '0', 6: 'x', 7: 'x' });
    expect(answers).toEqual([{ index: 4, label: 'Filters changed', value: 0 }]);
  });

  it('says what is wrong with a number that is not one and a date that is not one', () => {
    expect(answersOfDraft(items, { 4: 'two' }).problem).toBe('Filters changed takes a number.');
    expect(answersOfDraft(items, { 5: 'next week' }).problem).toBe('Come back on takes a date like 2026-12-31.');
    expect(answersOfDraft(items, { 4: '1,5' }).answers).toEqual([{ index: 4, label: 'Filters changed', value: 1.5 }]);
  });
});

describe("an entry's time", () => {
  it('is the time in Texas, and nothing for a time that is not one', () => {
    expect(entryTime('2026-12-28T15:41:00.000Z')).toMatch(/^9:41\sAM$/);
    expect(entryTime('never')).toBe('');
  });
});

// The office, 2026-12-29: "make the after photo required ... if not in truck, make them input it manual type, after photo is required and items are optional".
describe('what Complete visit needs', () => {
  const { completeBlocker, itemsUsedNote, ITEMS_USED_HEADING } = jest.requireActual<typeof import('@/src/utils/visit-work')>('@/src/utils/visit-work');

  it('is one after photo, sent already or taken on the sheet', () => {
    expect(completeBlocker({ sent: 0, taken: 0 })).toBe('Take at least one after photo to complete the visit.');
    expect(completeBlocker({ sent: 1, taken: 0 })).toBeNull();
    expect(completeBlocker({ sent: 0, taken: 2 })).toBeNull();
  });

  it('is nothing where the visit keeps no photographs', () => {
    expect(completeBlocker(null)).toBeNull();
  });

  it('never needs the items: nothing typed is no note', () => {
    expect(itemsUsedNote('')).toBeNull();
    expect(itemsUsedNote('  \n \n')).toBeNull();
  });

  it('sends what was typed as a note the office can tell apart, a line an item', () => {
    expect(itemsUsedNote(' 2 door hinges \n\n1 tube of caulk\r\n')).toBe(`${ITEMS_USED_HEADING}\n2 door hinges\n1 tube of caulk`);
  });
});
