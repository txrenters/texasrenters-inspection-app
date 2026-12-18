import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('./api', async (original) => ({ ...(await original<object>()), api: server.api }));

import { useGroupTemplate, useGroupTemplateChanges, useGroupTemplateMutations, useGroupTemplates } from './planning-queries';

const TEMPLATES = '/api/v1/admin/planning/group-templates';
const detail = (id: string) => ({ id, name: id, isActive: false, revision: 1, archivedAt: null, groups: [] });

/**
 * Reading a template's package changes times its newcomers through Mapbox,
 * which bills every read: $764 in October 2026. Changing one template refreshed
 * the list, and with it -- their keys begin with the list's -- the changes of
 * whichever template was open (2026-12-19).
 */
describe('a change to a group template', () => {
  beforeEach(() => {
    server.api.mockReset();
    server.api.mockImplementation((path: string) => {
      if (path === TEMPLATES) return Promise.resolve([]);
      return Promise.resolve(detail(path.slice(TEMPLATES.length + 1).split('/')[0]!));
    });
  });

  const reads = (path: string) => server.api.mock.calls.filter(([asked]) => asked === path).length;

  it.each([
    ['unarchive', 'other'],
    ['archive', 'other'],
    ['setActive', { id: 'other', active: true }],
  ] as const)('%s reads the list again, and not the open template’s billed package changes', async (name, input) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(
      () => ({
        list: useGroupTemplates(),
        open: useGroupTemplate('open'),
        changes: useGroupTemplateChanges('open'),
        mutations: useGroupTemplateMutations(),
      }),
      { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> },
    );
    await waitFor(() => expect(result.current.changes.isSuccess && result.current.list.isSuccess).toBe(true));

    await act(async () => {
      await (result.current.mutations[name].mutateAsync as (value: unknown) => Promise<unknown>)(input);
    });

    await waitFor(() => expect(reads(TEMPLATES)).toBe(2));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(reads(`${TEMPLATES}/open/changes`)).toBe(1);
    expect(reads(`${TEMPLATES}/open`)).toBe(1);
  });
});
