import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./api', () => ({
  api: vi.fn(async () => ({ property: { id: 'p-1' } })),
  queryString: () => '',
}));

import { useCreateClient } from './clients';
import { keys } from './queries';

// The office, 2026-12-23: "i add new address but it is not visible to map". The maps read where the
// properties are once and keep it half an hour, and nothing told them a place had been added.
describe('a place added in this app', () => {
  it('is read onto the maps at once: their list of where the properties are is read again', async () => {
    const client = new QueryClient();
    const invalidated = vi.spyOn(client, 'invalidateQueries');
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useCreateClient(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ name: 'Ada Lane' } as never);
    });

    expect(invalidated).toHaveBeenCalledWith({ queryKey: keys.propertyLocations });
    expect(invalidated).toHaveBeenCalledWith({ queryKey: ['admin', 'properties'] });
  });
});
