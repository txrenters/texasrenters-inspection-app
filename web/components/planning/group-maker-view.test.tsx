import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ManualState } from './manual-grouping';
import type { ManualLive } from './manual-grouping-view';
import type { TemplateLiveHandlers } from './use-template-live';

import { GroupMakerView } from './group-maker-view';

/**
 * The TBP Property Group maker (2026-09-30), live since 2026-10-01: every
 * change is saved as it is made, and others' changes appear as they are made.
 */

const hooks = vi.hoisted(() => ({
  useGroupMakerProperties: vi.fn(),
  useGroupTemplates: vi.fn(),
  useGroupTemplate: vi.fn(),
  useGroupTemplateChanges: vi.fn(),
  useGroupTemplateMutations: vi.fn(),
  usePlanQuarters: vi.fn(),
  usePlanNotBooked: vi.fn(),
  useGroupFileOnServer: vi.fn(),
  postGroupTemplateOps: vi.fn(),
  readGroupTemplate: vi.fn(),
  readNotBookedGroups: vi.fn(),
  planningKeys: {
    groupTemplates: ['group-templates'],
    groupTemplate: (id: string) => ['group-templates', id],
    groupTemplateChanges: (id: string) => ['group-templates', id, 'changes'],
  },
}));
vi.mock('@/lib/planning-queries', () => hooks);
vi.mock('@/lib/auth', () => ({
  usePermissions: () => ({ has: () => true }),
  useAuth: () => ({ profile: { id: 'me' } }),
}));
const url = vi.hoisted(() => ({ state: { template: '', notBooked: '' }, set: vi.fn() }));
vi.mock('@/lib/url-state', () => ({ useUrlState: () => [url.state, url.set] }));

/** The live channel, reduced to the handlers the maker gives it. */
const channel = vi.hoisted(() => ({ handlers: null as TemplateLiveHandlers | null, focus: vi.fn() }));
vi.mock('@/components/planning/use-template-live', () => ({
  useTemplateLive: (_templateId: string | null, handlers: TemplateLiveHandlers) => {
    channel.handlers = handlers;
    return { connected: true, focus: channel.focus };
  },
}));

/** The map and its panel, reduced to what the maker hands them and hears back. */
vi.mock('@/components/planning/manual-grouping-view', () => ({
  ManualGroupingView: function Stub({
    initial,
    onChange,
    live,
    only,
  }: {
    initial: { state: ManualState; minutesPerProperty: number };
    onChange: (snapshot: { state: ManualState; minutesPerProperty: number }) => void;
    live?: ManualLive;
    only?: ReadonlySet<number> | null;
  }) {
    const [state, setState] = useState(initial.state);
    useEffect(() => {
      if (!live) return;
      live.controls.current = { rebase: (apply) => setState((current) => apply(current)), setMinutes: () => undefined };
    }, [live]);
    useEffect(() => onChange({ state, minutesPerProperty: 30 }), [onChange, state]);
    return (
      <div data-testid="manual-grouping">
        <span data-testid="offered">{only ? [...only].sort().join(',') : 'every property'}</span>
        <span data-testid="groups">{state.groups.map((group) => `${group.name}: ${group.stops.join(',')}`).join(' | ')}</span>
        <span data-testid="editing">
          {[...(live?.editingBy ?? new Map())].map(([groupId, names]) => `${groupId}=${names.join('+')}`).join(' ')}
        </span>
        <button
          onClick={() => setState((current) => ({ groups: [{ ...current.groups[0]!, stops: [...current.groups[0]!.stops, 4] }] }))}
          type="button"
        >
          Add a stop
        </button>
      </div>
    );
  },
}));

const property = (buildingId: string) => ({
  buildingId,
  address: `${buildingId} Main St`,
  city: 'Houston',
  postalCode: '77009',
  latitude: 29.8,
  longitude: -95.4,
  approximate: false,
  zone: '1',
  hvacPlans: [],
  leases: [],
  units: [],
});

const TEMPLATE_ID = '6f0c1d2e-0000-4000-8000-000000000001';
const GROUP_ID = '6f0c1d2e-0000-4000-8000-000000000011';
const TEMPLATE = {
  id: TEMPLATE_ID,
  name: 'Outside in',
  isActive: false,
  minutesPerProperty: 30,
  revision: 4,
  archivedAt: null,
  createdAt: '2026-09-30T12:00:00.000Z',
  updatedAt: '2026-09-30T12:00:00.000Z',
  updatedBy: null,
};

const mutation = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false, variables: undefined as unknown });
let mutations: Record<string, ReturnType<typeof mutation>>;
/** Refresh on the package panel: the only read of it after the template opens. */
const refetchChanges = vi.fn();

const NORTH = { id: GROUP_ID, position: 1, name: 'North', color: '#e6194b' };

/** What the server says changed in the package under the open template (2026-10-15). */
const CHANGES = {
  templateId: TEMPLATE_ID,
  revision: 4,
  leavers: [
    {
      buildingId: 'gone',
      address: '9 Gone Ave',
      group: NORTH,
      reasons: [{ code: 'OPTED_OUT', since: '2026-10-14T15:00:00.000Z', by: 'Erika', detail: null }],
    },
  ],
  unplaced: [],
  newcomers: [
    {
      buildingId: 'b3',
      address: 'b3 Main St',
      city: 'Houston',
      zone: '1',
      firstOnReport: '2026-10-12T15:00:00.000Z',
      joinedAt: null,
      suggestions: [
        { group: NORTH, members: 2, target: 9, hasRoom: true, addedMinutes: 4, timing: 'ROAD', nearest: { address: 'b2 Main St', minutes: 3 } },
      ],
    },
  ],
};

function mount({
  templates = [{ ...TEMPLATE, groupCount: 1, propertyCount: 2 }] as unknown[],
  loading = false,
  changes = undefined as unknown,
  notBooked = undefined as unknown,
  templateGroups = [{ id: GROUP_ID, position: 1, name: 'North', color: '#e6194b', target: 9, buildingIds: ['b1', 'b2'] }] as unknown[],
  withoutPosition = 0,
} = {}) {
  hooks.useGroupTemplateChanges.mockReturnValue({ data: changes, refetch: refetchChanges, isFetching: false });
  hooks.usePlanQuarters.mockReturnValue({
    data: [{ id: 'plan-q4', quarterYear: 2026, quarterNumber: 4, status: 'PUBLISHED' }],
  });
  hooks.usePlanNotBooked.mockReturnValue({ data: notBooked, isError: false });
  hooks.useGroupMakerProperties.mockReturnValue({
    isLoading: false,
    data: { properties: [property('b1'), property('b2'), property('b3')], withoutPosition },
  });
  hooks.useGroupTemplates.mockReturnValue({ isLoading: loading, data: loading ? undefined : templates });
  hooks.useGroupTemplate.mockReturnValue({
    data: { ...TEMPLATE, groups: templateGroups },
  });
  hooks.postGroupTemplateOps.mockResolvedValue({ revision: 5 });
  mutations = { create: mutation(), save: mutation(), setActive: mutation(), archive: mutation(), unarchive: mutation(), match: mutation() };
  hooks.useGroupTemplateMutations.mockReturnValue(mutations);
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <GroupMakerView />
    </QueryClientProvider>,
  );
}

describe('the Group maker', () => {
  beforeEach(() => {
    url.state = { template: '', notBooked: '' };
    url.set.mockReset();
    hooks.postGroupTemplateOps.mockReset();
    refetchChanges.mockReset();
    channel.focus.mockReset();
  });

  it('asks for a first template when there is none', () => {
    mount({ templates: [] });

    expect(screen.getByText('No groupings yet')).toBeTruthy();
  });

  it('opens a template’s groups over every enrolled property, with no Save button to forget', () => {
    mount();

    expect(screen.getByTestId('groups').textContent).toBe('North: 2,3');
    expect(screen.queryByRole('button', { name: /^Save$/ })).toBeNull();
    expect(screen.getByText('All changes saved')).toBeTruthy();
    expect(screen.getByText('Live')).toBeTruthy();
  });

  /** Two new homes had no day in a quarter, and nothing here said what to do about it (2026-12-28). */
  it('says how many properties have no position, and where one is given', () => {
    mount({ withoutPosition: 2 });

    expect(screen.getByText(/2 enrolled properties have no position yet, so no group can hold them/)).toHaveTextContent(
      'Set one under Map position on the property’s page.',
    );
  });

  it('sends a change the moment it is made, as what was done', async () => {
    mount();

    fireEvent.click(screen.getByRole('button', { name: 'Add a stop' }));

    await waitFor(() => expect(hooks.postGroupTemplateOps).toHaveBeenCalledTimes(1));
    const [templateId, , ops] = hooks.postGroupTemplateOps.mock.calls[0]!;
    expect(templateId).toBe(TEMPLATE_ID);
    expect(ops).toEqual([{ type: 'stop.add', groupId: GROUP_ID, stop: 'b3' }]);
  });

  it('shows somebody else’s change as it is made, and sends nothing back for it', async () => {
    mount();

    act(() => channel.handlers!.onOps({
      templateId: TEMPLATE_ID,
      revision: 5,
      batchId: 'theirs',
      ops: [{ type: 'stop.add', groupId: GROUP_ID, stop: 'b3' }],
      by: { userId: 'maria', name: 'Maria' },
    }));

    await waitFor(() => expect(screen.getByTestId('groups').textContent).toBe('North: 2,3,4'));
    expect(hooks.postGroupTemplateOps).not.toHaveBeenCalled();
  });

  it('says who else is here, and which group each is building -- never this person', () => {
    mount();

    act(() =>
      channel.handlers!.onPresence([
        { userId: 'me', name: 'Ernie', groupId: GROUP_ID },
        { userId: 'maria', name: 'Maria Santos', groupId: GROUP_ID },
      ]),
    );

    expect(screen.getByText('Also here:')).toBeTruthy();
    expect(screen.getByText('Maria Santos')).toBeTruthy();
    expect(screen.getByTestId('editing').textContent).toBe(`${GROUP_ID}=Maria Santos`);
  });

  it('sends a new name once the typing stops', async () => {
    mount();

    fireEvent.change(screen.getByRole('textbox', { name: 'Template name' }), { target: { value: 'Outside in, Q1' } });

    await waitFor(() => expect(hooks.postGroupTemplateOps).toHaveBeenCalled(), { timeout: 2_000 });
    expect(hooks.postGroupTemplateOps.mock.calls[0]![2]).toEqual([{ type: 'template.update', name: 'Outside in, Q1' }]);
  });

  it('makes a template the one new quarters are built from', () => {
    mount();

    // In More since console-development, with Archive: done once, not a toolbar's worth of buttons.
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More' }), { button: 0, pointerId: 1, pointerType: 'mouse' });
    fireEvent.click(screen.getByRole('menuitem', { name: /Use for new quarters/ }));

    expect(mutations.setActive!.mutate.mock.calls[0][0]).toEqual({ id: TEMPLATE_ID, active: true });
  });

  it('still asks before archiving, from More', () => {
    mount();

    fireEvent.pointerDown(screen.getByRole('button', { name: 'More' }), { button: 0, pointerId: 1, pointerType: 'mouse' });
    fireEvent.click(screen.getByRole('menuitem', { name: /^Archive…/ }));

    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(mutations.archive!.mutate).not.toHaveBeenCalled();
  });

  /** The office, 2026-12-19: "there's no archive where we can see the archive ones". */
  describe('archived templates', () => {
    const OPEN = { ...TEMPLATE, groupCount: 1, propertyCount: 2 };
    const Q4 = { ...TEMPLATE, id: 'archived-q4', name: 'Q4 2026', archivedAt: '2026-12-18T18:32:42.987Z', groupCount: 46, propertyCount: 404 };
    // 02:10 UTC on the 19th is still the evening of the 18th in Texas.
    const Q1 = { ...TEMPLATE, id: 'archived-q1', name: 'Q1 2027', archivedAt: '2026-12-19T02:10:00.000Z', groupCount: 47, propertyCount: 405 };
    const showArchived = () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: 'More' }), { button: 0, pointerId: 1, pointerType: 'mouse' });
      fireEvent.click(screen.getByRole('menuitem', { name: /Archived templates/ }));
      return screen.getByRole('dialog');
    };

    it('are listed from More, the last one archived first, with their size and the Texas day', () => {
      mount({ templates: [OPEN, Q4, Q1] });

      const dialog = showArchived();

      expect(within(dialog).getAllByRole('listitem').map((row) => row.querySelector('p')!.textContent)).toEqual(['Q1 2027', 'Q4 2026']);
      expect(within(dialog).getByText(/47 groups · 405 properties · archived Dec 18, 2026/)).toBeTruthy();
      expect(within(dialog).queryByText('Outside in')).toBeNull();
    });

    it('come back with Unarchive, the list staying open while there are more', () => {
      mount({ templates: [OPEN, Q4, Q1] });

      const dialog = showArchived();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Unarchive Q4 2026' }));

      const [id, { onSuccess }] = mutations.unarchive!.mutate.mock.calls[0]!;
      expect(id).toBe('archived-q4');
      act(() => onSuccess({ ...Q4, archivedAt: null }));
      expect(screen.getByRole('dialog')).toBeTruthy();
    });

    it('close the list once the last one is back', async () => {
      mount({ templates: [OPEN, Q4] });

      fireEvent.click(within(showArchived()).getByRole('button', { name: 'Unarchive Q4 2026' }));
      act(() => mutations.unarchive!.mutate.mock.calls[0]![1].onSuccess({ ...Q4, archivedAt: null }));

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('says so when there are none', () => {
      mount();

      expect(within(showArchived()).getByText('No template is archived.')).toBeTruthy();
    });

    it('can be reached when every template is archived', () => {
      mount({ templates: [Q4, Q1] });

      fireEvent.click(screen.getByRole('button', { name: 'Archived templates (2)' }));

      expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Unarchive Q1 2027' })).toBeTruthy();
    });

    /**
     * One brought back is the newest change, and with none active and none in
     * the address the newest is what the page opens: it took the place of the
     * template somebody was working on.
     */
    it('do not take the place of the open template when they come back', () => {
      const view = mount({ templates: [OPEN, Q4] });
      expect(hooks.useGroupTemplate).toHaveBeenLastCalledWith(TEMPLATE_ID);

      hooks.useGroupTemplates.mockReturnValue({ isLoading: false, data: [{ ...Q4, archivedAt: null }, OPEN] });
      view.rerender(
        <QueryClientProvider client={new QueryClient()}>
          <GroupMakerView />
        </QueryClientProvider>,
      );

      expect(hooks.useGroupTemplate).toHaveBeenLastCalledWith(TEMPLATE_ID);
    });
  });

  describe('benefit package changes (2026-10-15)', () => {
    it('lists who left, with the group each is still in and why, and who is new, with where each would fit', () => {
      mount({ changes: CHANGES });

      expect(screen.getByText(/1 left the package · 1 new, not in a group/)).toBeTruthy();
      expect(screen.getByText('9 Gone Ave')).toBeTruthy();
      expect(screen.getByText(/Opted out of the benefit package on Oct 14, 2026 by Erika/)).toBeTruthy();
      const fit = screen.getByRole('button', { name: 'Add b3 Main St to North' });
      expect(fit.textContent).toContain('+4 min');
      expect(fit.textContent).toContain('2 of 9');
    });

    it('puts a newcomer in the suggested group on the map, and sends it as a click would', async () => {
      mount({ changes: CHANGES });

      fireEvent.click(screen.getByRole('button', { name: 'Add b3 Main St to North' }));

      await waitFor(() => expect(screen.getByTestId('groups').textContent).toBe('North: 2,3,4'));
      await waitFor(() => expect(hooks.postGroupTemplateOps).toHaveBeenCalledTimes(1));
      expect(hooks.postGroupTemplateOps.mock.calls[0]![2]).toEqual([{ type: 'stop.add', groupId: GROUP_ID, stop: 'b3' }]);
      // Off the list at once, from what the page knows: no read of the panel for it.
      expect(screen.queryByRole('button', { name: 'Add b3 Main St to North' })).toBeNull();
    });

    it('takes a leaver out of its group: only the saved template changes, it was never drawn', async () => {
      mount({ changes: CHANGES });

      fireEvent.click(screen.getByRole('button', { name: 'Take 9 Gone Ave out of North' }));

      await waitFor(() => expect(hooks.postGroupTemplateOps).toHaveBeenCalledTimes(1));
      expect(hooks.postGroupTemplateOps.mock.calls[0]![2]).toEqual([{ type: 'stop.remove', stop: 'gone' }]);
      expect(screen.getByTestId('groups').textContent).toBe('North: 2,3');
      expect(screen.queryByText('9 Gone Ave')).toBeNull();
    });

    /**
     * The October 2026 Mapbox invoice: the panel was read again 1.5 s after
     * every saved edit, and every read timed its newcomers on the road. Now it
     * is read when the template opens and on Refresh, and never because of an edit.
     */
    it('is not read again because of an edit', async () => {
      const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
      mount({ changes: CHANGES });
      invalidate.mockClear();

      fireEvent.click(screen.getByRole('button', { name: 'Add b3 Main St to North' }));
      await waitFor(() => expect(hooks.postGroupTemplateOps).toHaveBeenCalledTimes(1));
      // Past the 1.5 s the old re-read waited for.
      await new Promise((resolve) => setTimeout(resolve, 1_700));

      expect(invalidate).not.toHaveBeenCalled();
      expect(refetchChanges).not.toHaveBeenCalled();
      invalidate.mockRestore();
    });

    it('reads it again on Refresh', () => {
      mount({ changes: CHANGES });

      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

      expect(refetchChanges).toHaveBeenCalledTimes(1);
    });

    it('says so when nothing changed', () => {
      mount({ changes: { ...CHANGES, leavers: [], newcomers: [] } });

      expect(screen.getByText(/every property in it is in a group, and none of the template.s has left/)).toBeTruthy();
    });
  });

  /**
   * The office (2026-10-15): unschedule the rest of Q4 "so we can regroup them
   * using the tbp group maker". Only the properties a Rebuild would lay out are
   * offered; nothing already in a group is taken out of it.
   */
  describe('drawing a template for the rest of a quarter', () => {
    it('offers a quarter’s properties not booked yet', () => {
      mount();

      // Radix opens a select on pointer-down, as it does a menu.
      fireEvent.pointerDown(screen.getByRole('combobox', { name: 'Properties shown' }), {
        button: 0,
        pointerId: 1,
        pointerType: 'mouse',
      });
      fireEvent.click(screen.getByRole('option', { name: /Q4 2026 · unscheduled visits/ }));
      expect(url.set).toHaveBeenCalledWith({ notBooked: 'plan-q4' });
    });

    it('hands the map only those properties, and says how many and why', () => {
      url.state = { template: '', notBooked: 'plan-q4' };
      mount({ notBooked: { planId: 'plan-q4', quarter: 'Q4 2026', visits: 3, buildingIds: ['b2', 'b3', 'b-gone'] } });

      // Rows are numbered from 2, as a file's are: b2 is row 3, b3 row 4.
      expect(screen.getByTestId('offered').textContent).toBe('3,4');
      expect(screen.getByText(/Showing the 2 properties of Q4 2026’s unscheduled/)).toBeTruthy();
      expect(screen.getByText(/1 more have no position, or left the package/)).toBeTruthy();
    });

    /**
     * The office (2026-10-15): "we should have a way on the tbp group maker too
     * to regroup those unscheduled visits for the Q4" -- grouped by the build's
     * own rules, saved as a new template, and opened with only those offered.
     */
    it('makes a template of a quarter’s unscheduled visits in one step, and opens it', async () => {
      mount({ notBooked: { planId: 'plan-q4', quarter: 'Q4 2026', visits: 3, buildingIds: ['b2', 'b3'] } });
      hooks.readNotBookedGroups.mockResolvedValue({
        planId: 'plan-q4',
        quarter: 'Q4 2026',
        visits: 3,
        withoutPosition: 0,
        groups: [{ buildingIds: ['b3', 'b2'], visits: 3 }],
      });
      mutations.create.mutateAsync.mockResolvedValue({ id: 'template-new', name: 'Q4 2026 regroup' });

      fireEvent.click(screen.getByRole('button', { name: 'Regroup unscheduled visits' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('3 unscheduled visits in Q4 2026.')).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('radio', { name: /Grouped for me into compact days/ }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Make the template' }));

      await waitFor(() => expect(url.set).toHaveBeenCalledWith({ template: 'template-new', notBooked: 'plan-q4' }));
      expect(hooks.readNotBookedGroups).toHaveBeenCalledWith('plan-q4');
      expect(mutations.create.mutateAsync.mock.calls[0]![0]).toMatchObject({
        name: 'Q4 2026 regroup',
        groups: [{ name: 'Group 1', target: 2, buildingIds: ['b3', 'b2'] }],
      });
    });

    /** The office (2026-10-15): "so I can manually regroup them without hassle". */
    it('starts with nothing grouped unless asked, so the office groups them by hand', async () => {
      mount({ notBooked: { planId: 'plan-q4', quarter: 'Q4 2026', visits: 3, buildingIds: ['b2', 'b3'] } });
      hooks.readNotBookedGroups.mockResolvedValue({
        planId: 'plan-q4',
        quarter: 'Q4 2026',
        visits: 3,
        withoutPosition: 0,
        groups: [{ buildingIds: ['b3', 'b2'], visits: 3 }],
      });
      mutations.create.mutateAsync.mockResolvedValue({ id: 'template-new', name: 'Q4 by hand' });

      fireEvent.click(screen.getByRole('button', { name: 'Regroup unscheduled visits' }));
      const dialog = await screen.findByRole('dialog');
      expect((within(dialog).getByRole('radio', { name: /Nothing grouped — I group them by hand/ }) as HTMLInputElement).checked).toBe(true);
      fireEvent.change(within(dialog).getByLabelText('Template name'), { target: { value: 'Q4 by hand' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Make the template' }));

      await waitFor(() => expect(url.set).toHaveBeenCalledWith({ template: 'template-new', notBooked: 'plan-q4' }));
      expect(mutations.create.mutateAsync.mock.calls[0]![0]).toEqual({ name: 'Q4 by hand', minutesPerProperty: 30, groups: [] });
    });

    /**
     * The year-round template under the filter: every Q4 property is inside its
     * groups, so the map shows them all. Said so, with the way to a Q4 template.
     */
    it('says why a template of every property shows everything, and offers a template of the quarter alone', async () => {
      url.state = { template: '', notBooked: 'plan-q4' };
      mount({
        notBooked: { planId: 'plan-q4', quarter: 'Q4 2026', visits: 1, buildingIds: ['b2'] },
        templateGroups: [{ id: GROUP_ID, position: 1, name: 'North', color: '#e6194b', target: 9, buildingIds: ['b1', 'b2', 'b3'] }],
      });

      expect(screen.getByText(/groups every property, so Q4 2026’s 1 unscheduled properties are all inside its groups/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Start a Q4 2026 template' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Regroup unscheduled visits')).toBeTruthy();
    });

    it('leaves out the package changes under a quarter’s filter, where every other property would read as new', () => {
      url.state = { template: '', notBooked: 'plan-q4' };
      mount({
        notBooked: { planId: 'plan-q4', quarter: 'Q4 2026', visits: 2, buildingIds: ['b2', 'b3'] },
        changes: { templateId: TEMPLATE_ID, revision: 4, leavers: [], unplaced: [], newcomers: [] },
      });

      expect(screen.queryByText('Benefit package changes')).toBeNull();
    });

    /**
     * Nor asked for. Each read times its joiners through Mapbox, which bills
     * them, and the Q4 templates were drawn under this filter on 15 October
     * with the hidden panel read again after every edit.
     */
    it('does not ask for the package changes it is not showing', () => {
      url.state = { template: '', notBooked: 'plan-q4' };
      mount({ notBooked: { planId: 'plan-q4', quarter: 'Q4 2026', visits: 2, buildingIds: ['b2', 'b3'] } });

      expect(hooks.useGroupTemplateChanges).toHaveBeenLastCalledWith(TEMPLATE_ID, false);
    });

    it('asks for them when every property is shown', () => {
      mount({ changes: CHANGES });

      expect(hooks.useGroupTemplateChanges).toHaveBeenLastCalledWith(TEMPLATE_ID, true);
    });

    it('makes nothing for a quarter with no unscheduled visits', async () => {
      mount({ notBooked: { planId: 'plan-q4', quarter: 'Q4 2026', visits: 0, buildingIds: [] } });

      fireEvent.click(screen.getByRole('button', { name: 'Regroup unscheduled visits' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(/has no unscheduled visits/)).toBeTruthy();
      expect((within(dialog).getByRole('button', { name: 'Make the template' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('offers every property until a quarter is chosen', () => {
      mount();

      expect(screen.getByTestId('offered').textContent).toBe('every property');
    });
  });

  /** Console-development: the page's name stays while its data loads, rather than a blank skeleton. */
  it('keeps the title while the templates load', () => {
    mount({ loading: true });

    expect(screen.getByRole('heading', { name: 'TBP group maker' })).toBeTruthy();
  });
});
