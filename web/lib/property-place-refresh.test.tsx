import { QueryClient, QueryClientProvider, type QueryKey } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => vi.fn());
vi.mock('./api', async (importOriginal) => ({ ...(await importOriginal<object>()), api }));

const { planningKeys } = await import('./planning-queries');
const { keys, useAdminMutations } = await import('./queries');

/**
 * What is read again once a property is given a position (2026-12-28): its page,
 * the maps, and the Group maker the next time it is opened -- which is where the
 * office goes next, to put the property in a group.
 */
function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const seen: QueryKey[] = [keys.property('building-1'), keys.propertyLocations, planningKeys.groupMakerProperties];
  for (const key of seen) client.setQueryData(key, {});
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useAdminMutations(), { wrapper });
  return { result, stale: () => seen.map((key) => client.getQueryState(key)?.isInvalidated) };
}

afterEach(() => api.mockReset());

describe('a property given a position', () => {
  it('is sent with its distances, once, and read again everywhere it is drawn', async () => {
    api.mockResolvedValue({ enterRadiusMeters: 30, exitRadiusMeters: 40, geofenceMoved: true });
    const { result, stale } = setup();
    expect(stale()).toEqual([false, false, false]);

    const body = { enterRadiusMeters: 30, exitRadiusMeters: 40, latitude: 29.875, longitude: -95.183 };
    result.current.setPropertyGeofence.mutate({ propertyId: 'building-1', ...body });

    await waitFor(() => expect(stale()).toEqual([true, true, true]));
    expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/properties/building-1/geofence', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  });

  it('leaves everything as it was when the server refuses it', async () => {
    api.mockRejectedValue(new Error('That is outside Texas, where every property is.'));
    const { result, stale } = setup();

    result.current.setPropertyGeofence.mutate({
      propertyId: 'building-1',
      enterRadiusMeters: 30,
      exitRadiusMeters: 40,
      latitude: 40.7128,
      longitude: -74.006,
    });

    await waitFor(() => expect(result.current.setPropertyGeofence.isError).toBe(true));
    expect(stale()).toEqual([false, false, false]);
  });
});
