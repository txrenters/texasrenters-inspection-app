import { otherMaterialProblem, otherMaterialsCount, quantityTyped } from '@/src/utils/other-materials';

/** What was used on a job that was not on the truck, typed on the phone (the office, 2026-12-29). */
describe('an item typed because it was not on the truck', () => {
  it('reads how many as a number, with a comma or a point', () => {
    expect(quantityTyped('2')).toBe(2);
    expect(quantityTyped(' 0.5 ')).toBe(0.5);
    expect(quantityTyped('1,5')).toBe(1.5);
  });

  it('reads nothing usable from a blank, a word, zero, or more than two decimals', () => {
    for (const typed of ['', 'two', '0', '0.00', '1.234', '-1', '12345']) expect(quantityTyped(typed)).toBeNull();
  });

  it('needs what it is and how many before it is added, and nothing else', () => {
    expect(otherMaterialProblem(' ', '1')).toBe('Say what the item is.');
    expect(otherMaterialProblem('Door hinge', 'a few')).toBe('Say how many, as a number: 2, or 0.5.');
    expect(otherMaterialProblem('Door hinge', '2')).toBeNull();
  });

  it('is counted on the job’s Materials row, and not mentioned when there is none', () => {
    expect(otherMaterialsCount([])).toBeNull();
    expect(otherMaterialsCount([{ id: 'a' }, { id: 'b' }])).toBe('2 written by hand');
  });
});
