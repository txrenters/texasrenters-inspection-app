import { describe, expect, it } from 'vitest';

import { moveKindsNamed, titleForInspectionType } from '../src/contracts/inspection-title';

describe('titleForInspectionType', () => {
  it('swaps a move-in title to the move-out it became, keeping the zone and the rest', () => {
    expect(titleForInspectionType('Zone 2 - Move in inspection', 'MOVE_OUT')).toBe('Zone 2 - Move out inspection');
    expect(titleForInspectionType('Zone 2 - Move out inspection', 'MOVE_IN')).toBe('Zone 2 - Move in inspection');
  });

  it('keeps how the words were written', () => {
    expect(titleForInspectionType('move-in walk', 'MOVE_OUT')).toBe('move-out walk');
    expect(titleForInspectionType('MOVE IN INSPECTION', 'MOVE_OUT')).toBe('MOVE OUT INSPECTION');
    expect(titleForInspectionType('Movein', 'MOVE_OUT')).toBe('Moveout');
    expect(titleForInspectionType('Move-Out, then Move-Out photos', 'MOVE_IN')).toBe('Move-In, then Move-In photos');
  });

  it('leaves a title that already names the right kind, both kinds, or neither', () => {
    expect(titleForInspectionType('Zone 2 - Move out inspection', 'MOVE_OUT')).toBe('Zone 2 - Move out inspection');
    expect(titleForInspectionType('Move out / Move in', 'MOVE_OUT')).toBe('Move out / Move in');
    expect(titleForInspectionType('Zone 2 - Q3 2026 Tenant Benefit Package', 'MOVE_OUT')).toBe(
      'Zone 2 - Q3 2026 Tenant Benefit Package',
    );
  });

  it('never changes the title of any other kind of inspection', () => {
    expect(titleForInspectionType('Move in inspection', 'OCCUPIED')).toBe('Move in inspection');
    expect(titleForInspectionType('Move in inspection', 'HVAC')).toBe('Move in inspection');
  });

  it('does not read words that only start like a move', () => {
    expect(titleForInspectionType('Remove inspection sticker', 'MOVE_OUT')).toBe('Remove inspection sticker');
    expect(titleForInspectionType('Move inspection to Friday', 'MOVE_OUT')).toBe('Move inspection to Friday');
  });

  it('passes an empty title through', () => {
    expect(titleForInspectionType(null, 'MOVE_OUT')).toBeNull();
    expect(titleForInspectionType('', 'MOVE_OUT')).toBe('');
  });
});

describe('moveKindsNamed', () => {
  it('names each kind a title mentions', () => {
    expect([...moveKindsNamed('Zone 2 - Move in inspection')]).toEqual(['MOVE_IN']);
    expect([...moveKindsNamed('move-out and move in')].sort()).toEqual(['MOVE_IN', 'MOVE_OUT']);
    expect(moveKindsNamed('Occupied inspection').size).toBe(0);
  });
});
