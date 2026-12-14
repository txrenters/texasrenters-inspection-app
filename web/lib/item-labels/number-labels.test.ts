import { beforeEach, describe, expect, it, vi } from 'vitest';

import { numberLabels } from './download-labels';

const api = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ api }));

/**
 * A number for every label (the office, 2026-12-15): printing asks the server
 * for each sticker's own code, by item code, so a receipt's labels (which name
 * only the code) are numbered as the Stock tab's are.
 */
describe('numbering labels as they print', () => {
  beforeEach(() => api.mockReset());

  it('asks for as many as each item prints, and puts each sticker code on its own label', async () => {
    api.mockResolvedValue({
      pieces: [
        { code: 'FLT-16251', number: 41, label: 'FLT-16251.0041' },
        { code: 'FLT-16251', number: 42, label: 'FLT-16251.0042' },
        { code: 'BAT-9V', number: 43, label: 'BAT-9V.0043' },
      ],
    });
    const picks = await numberLabels([
      { code: 'FLT-16251', name: 'Filter 16x25x1', unit: 'pcs', copies: 2 },
      { code: 'BAT-9V', name: 'Battery, 9 V', unit: 'pcs', copies: 1 },
      { code: 'NONE-1', name: 'Not printed', unit: 'pcs', copies: 0 },
    ]);
    expect(api).toHaveBeenCalledWith('/api/v1/admin/inventory/pieces', {
      method: 'POST',
      body: JSON.stringify({
        lines: [
          { code: 'FLT-16251', count: 2 },
          { code: 'BAT-9V', count: 1 },
        ],
      }),
    });
    expect(picks.map((pick) => pick.pieces)).toEqual([['FLT-16251.0041', 'FLT-16251.0042'], ['BAT-9V.0043'], []]);
  });

  it('asks nothing when nothing prints', async () => {
    expect(await numberLabels([{ code: 'FLT-16251', name: 'Filter', unit: 'pcs', copies: 0 }])).toHaveLength(1);
    expect(api).not.toHaveBeenCalled();
  });
});
