import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OtherMaterialsList } from './other-materials-list';

/**
 * What the technician used on a job that was not on the truck (the office,
 * 2026-12-29: "if the item is not ont truck at least they can record it"), as
 * the office reads it on the job. One read of this app's own API. Invented.
 */

const server = vi.hoisted(() => ({ paths: [] as string[], answer: {} as unknown }));
vi.mock('@/lib/api', () => ({
  api: async (path: string) => {
    server.paths.push(path);
    return server.answer;
  },
}));

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <OtherMaterialsList inspectionId="insp-1" />
    </QueryClientProvider>,
  );

beforeEach(() => {
  server.paths = [];
});

describe('the items a technician wrote by hand, on the job', () => {
  it('lists each with how many, its note, who and when, from one read', async () => {
    server.answer = {
      items: [
        { id: 'm-1', name: 'Door hinge', quantity: 2, note: 'brass', addedAt: '2026-12-29T15:00:00.000Z', by: 'Ada Lane' },
        { id: 'm-2', name: 'Tube of caulk', quantity: 0.5, note: '', addedAt: '2026-12-29T15:05:00.000Z', by: null },
      ],
    };
    mount();
    expect(await screen.findByText('2 × Door hinge')).toBeDefined();
    expect(screen.getByText('brass')).toBeDefined();
    expect(screen.getByText('0.5 × Tube of caulk')).toBeDefined();
    expect(screen.getByText(/Ada Lane/)).toBeDefined();
    expect(server.paths).toEqual(['/api/v1/admin/inspections/insp-1/other-materials']);
  });

  it('draws nothing for a job with none, or an answer that is no list', async () => {
    server.answer = { items: [] };
    const none = mount();
    await vi.waitFor(() => expect(server.paths).toHaveLength(1));
    expect(none.container.textContent).toBe('');
    server.answer = { queued: false };
    const odd = mount();
    await vi.waitFor(() => expect(server.paths).toHaveLength(2));
    expect(odd.container.textContent).toBe('');
  });
});
