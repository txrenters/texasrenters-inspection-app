import {
  workOrderJobberInstructions,
  workOrderJobberTitle,
  type JobberDayComparison,
  type JobberScheduleEdits,
  type ScheduleDayItem,
} from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ScheduleEditsContext } from '@/lib/jobber-visit-changes';
import { ScheduleDraftContext, createDraftStore } from '@/lib/schedule-draft';
import { PendingWorkOrderProvider } from '@/lib/pending-work-order';
import { ITEM_TYPE, calendarRows, dayColumns, statusGroup, typeKeyOf } from '@/lib/schedule-calendar';

import { NewWorkGround, NewWorkHost } from './new-work-popover';
import { forgetPhotos } from '@/components/area-evidence/photo-cache';

import { ScheduleItemPopup, durationWords, trackedTimeWords } from './schedule-item-popup';

/**
 * A click on a person's empty ground on the Day view (2026-12-01): Jobber's
 * small window, with Job, Request, Task and Event. A task and an event are the
 * app's own records -- one request to this app when Save is pressed, none to
 * Jobber or a map provider -- and with the switch off the ground does nothing.
 */

const JOBBER = '/api/v1/admin/integrations/jobber';
const ADA = '30000000-0000-4000-8000-000000000001';
const BEN = '30000000-0000-4000-8000-000000000002';
const calls = vi.hoisted(() => ({ made: [] as Array<{ path: string; method: string; body: any }> }));
const server = vi.hoisted(() => ({
  refuse: null as string | null,
  /** The one property the search finds. A task's address is checked as an id before it is sent. */
  propertyId: 'p1',
  /** The office's supply stores, for a task's Store picker. None until a test puts some there. */
  stores: [] as unknown[],
  /** The picked property's active units, and its approved rooms. */
  units: [] as Array<{ id: string; isActive: boolean; name?: string }>,
  areas: [{ id: 'a1', name: 'Kitchen', status: 'APPROVED', unitId: null, source: 'IMPORTED' }] as unknown[],
  /** The Work orders page's rows, and one work order in full. Invented. */
  workOrders: [] as unknown[],
  workOrder: null as unknown,
  workOrderRefused: null as string | null,
  /** What Propertyware has for the building's access fields, and whether this person may see them. Invented. */
  access: [] as Array<{ name: string; label: string; value: string }>,
  accessRefused: null as string | null,
  /** Jobber's Add Line Item list, and whether Save can send now. */
  catalog: { items: [] as unknown[], canSend: true, reason: null as string | null },
  /** The street and zone an inspection's title is written from, and whether they can be read. Invented. */
  titleParts: { address: '12 Sample St' as string | null, zone: '2' as string | null },
  titlePartsRefused: null as string | null,
  /** Addresses saved in Jobber that are not a place here yet, as this app's copy has them. Invented. */
  jobberAddresses: [] as unknown[],
  /** Addresses nobody has yet, as the free services would suggest them. Invented. */
  suggested: [] as unknown[],
}));

vi.mock('@/lib/api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  // One of a task's photographs, read from this app's own storage.
  apiBlob: async (path: string) => {
    calls.made.push({ path, method: 'GET', body: undefined });
    return new Blob(['a photograph']);
  },
  api: async (path: string, init: { method?: string; body?: string } = {}) => {
    const method = init.method ?? 'GET';
    calls.made.push({ path, method, body: init.body ? JSON.parse(init.body) : undefined });
    if (method !== 'GET' && server.refuse) throw new Error(server.refuse);
    if (path.includes('/admin/properties?'))
      return {
        page: 1,
        totalPages: 1,
        items: [{ id: server.propertyId, name: '12 Sample St', addressLine1: '12 Sample St', city: 'Testville', state: 'TX', postalCode: '00000' }],
      };
    // "Create client or address": the clients made here, and a new one with its address. Invented.
    if (path.endsWith('/admin/clients') && method === 'GET') return [];
    if (path.includes('/admin/jobber-addresses')) return server.jobberAddresses;
    if (path.includes('/admin/addresses/suggest')) return { suggestions: server.suggested };
    if (path.endsWith('/clients/from-jobber'))
      return {
        client: { id: 'client-2', name: 'Sample Depot' },
        property: { id: 'place-2', externalId: 'client-address-y', name: 'Sample Depot', addressLine1: '200 Sample Depot Ln', addressLine2: null, city: 'Testville', state: 'TX', postalCode: '00000', sourceSystem: 'client', appClientId: 'client-2', isActive: true, lastSyncedAt: '2026-12-17T00:00:00.000Z', portfolio: null },
        onMap: true,
      };
    if (path.endsWith('/admin/clients'))
      return {
        client: { id: 'client-1', name: 'Sample Supply Co' },
        property: {
          id: 'place-1',
          externalId: 'client-address-x',
          name: 'Sample Supply Co',
          addressLine1: '100 Sample Store Rd',
          addressLine2: null,
          city: 'Testville',
          state: 'TX',
          postalCode: '00000',
          sourceSystem: 'client',
          isActive: true,
          lastSyncedAt: '2026-12-17T00:00:00.000Z',
          portfolio: null,
        },
        onMap: true,
      };
    if (path.endsWith('/units?page=1&pageSize=100')) return { items: server.units };
    if (path.endsWith('/areas')) return server.areas;
    if (path.endsWith('/day/line-items')) return server.catalog;
    if (path.endsWith('/job-title-parts')) {
      if (server.titlePartsRefused) throw new Error(server.titlePartsRefused);
      return server.titleParts;
    }
    if (path.endsWith('/private-details')) {
      if (server.accessRefused) throw new Error(server.accessRefused);
      return { access: server.access, ownerPhones: null };
    }
    if (path.endsWith('/work-order')) {
      if (server.workOrderRefused) throw new Error(server.workOrderRefused);
      return server.workOrder;
    }
    if (path.includes('/admin/inspections?')) {
      // A page of them, as the API cuts the list.
      const asked = new URLSearchParams(path.split('?')[1]);
      const page = Number(asked.get('page') ?? 1);
      const size = Number(asked.get('pageSize') ?? 20);
      return {
        page,
        totalPages: Math.max(1, Math.ceil(server.workOrders.length / size)),
        total: server.workOrders.length,
        items: server.workOrders.slice((page - 1) * size, page * size),
      };
    }
    if (path.endsWith('/day/requests')) return { jobberRequestId: 'request-1' };
    if (path.endsWith('/day/jobs')) return { jobberJobId: 'job-1', jobberVisitId: 'visit-1', jobNumber: 501 };
    if (path.endsWith('/admin/schedule/jobs')) return { inspectionId: 'inspection-1' };
    if (path.endsWith('/day/stores')) return server.stores;
    if (path.endsWith('/day/assignees'))
      return [
        { technicianId: '30000000-0000-4000-8000-000000000001', name: 'Ada Lane' },
        { technicianId: '30000000-0000-4000-8000-000000000002', name: 'Ben Sample' },
      ];
    return {};
  },
}));

const writes = () => calls.made.filter((call) => call.method !== 'GET');
const newJob = vi.fn();

// jsdom has neither, and a task's photograph is shown from an object URL.
URL.createObjectURL = vi.fn(() => 'blob:task-photo');
URL.revokeObjectURL = vi.fn();

/** The work order the Schedule is holding for "Create job", if any, and its letting go. */
const holding = { order: null as unknown, clear: vi.fn() };

/** What the open form is telling the map, as the map would read it. */
let drafts = createDraftStore();

/** The ground under the Schedule's one window, as the calendar holds them; `shown` false is another day's columns. */
function Ground({ mode, enabled, shown = true }: { mode: JobberScheduleEdits; enabled: boolean; shown?: boolean }) {
  return (
    <PendingWorkOrderProvider value={holding as never}>
      <ScheduleEditsContext.Provider value={mode}>
        <ScheduleDraftContext.Provider value={drafts}>
          <NewWorkHost>
            <div data-keeps-new-work="">
              <button type="button">Next day</button>
            </div>
            {shown ? (
              <NewWorkGround
                data-testid="ground"
                date="2026-12-01"
                enabled={enabled}
                onNewJob={newJob}
                technician={{ id: ADA, name: 'Ada Lane' }}
              >
                <button type="button">A visit card</button>
              </NewWorkGround>
            ) : null}
          </NewWorkHost>
        </ScheduleDraftContext.Provider>
      </ScheduleEditsContext.Provider>
    </PendingWorkOrderProvider>
  );
}

function mountGround(mode: JobberScheduleEdits, enabled = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  drafts = createDraftStore();
  const view = render(
    <QueryClientProvider client={client}>
      <Ground enabled={enabled} mode={mode} />
    </QueryClientProvider>,
  );
  return {
    ...view,
    /** Another day is shown: the columns that were clicked are gone. */
    showAnotherDay: () =>
      view.rerender(
        <QueryClientProvider client={client}>
          <Ground enabled={enabled} mode={mode} shown={false} />
        </QueryClientProvider>,
      ),
  };
}

const openOn = async (tab: 'Job' | 'Request' | 'Task' | 'Event') => {
  fireEvent.click(screen.getByTestId('ground'));
  const window_ = await screen.findByRole('dialog', { name: 'New work' });
  const trigger = within(window_).getByRole('tab', { name: tab });
  fireEvent.mouseDown(trigger);
  fireEvent.focus(trigger);
  await waitFor(() => expect(trigger.getAttribute('aria-selected')).toBe('true'));
  return window_;
};

beforeEach(() => {
  calls.made = [];
  forgetPhotos();
  server.refuse = null;
  server.jobberAddresses = [];
  server.suggested = [];
  holding.order = null;
  holding.clear.mockReset();
  server.propertyId = 'p1';
  server.stores = [];
  server.units = [];
  server.areas = [{ id: 'a1', name: 'Kitchen', status: 'APPROVED', unitId: null, source: 'IMPORTED' }];
  server.catalog = {
    items: [
      { id: 'svc-moveout', name: 'Move Out Inspection', description: null, unitPrice: 75, category: 'SERVICE' },
      { id: 'svc-filter', name: 'Filter Change', description: 'One filter', unitPrice: 39.99, category: 'SERVICE' },
      { id: 'svc-winter', name: 'Winterize House', description: null, unitPrice: null, category: 'SERVICE' },
    ],
    canSend: true,
    reason: null,
  };
  server.workOrderRefused = null;
  server.access = [];
  server.accessRefused = null;
  server.titleParts = { address: '12 Sample St', zone: '2' };
  server.titlePartsRefused = null;
  server.workOrders = [
    {
      id: 'insp-wo-1',
      workOrderNumber: 44833,
      propertywareBuilding: { id: 'p-wo', name: '12 Sample St', addressLine1: '12 Sample St', city: 'Testville', state: 'TX' },
      propertywareUnit: { id: 'u-wo', name: 'B' },
      jobberSchedule: null,
    },
    {
      id: 'insp-wo-2',
      workOrderNumber: 44834,
      propertywareBuilding: { id: 'p-2', name: '9 Example Ave', addressLine1: '9 Example Ave', city: 'Testville', state: 'TX' },
      propertywareUnit: null,
      jobberSchedule: { scheduled: true, date: '2026-12-03', startAt: null, team: [], completed: false },
    },
  ];
  server.workOrder = {
    number: 44833,
    zone: '4',
    category: 'General Maintenance',
    type: 'Service',
    address: '12 Sample St, Testville, TX 00000',
    description: ' The unit will not kick on. ',
    tenants: [{ name: 'Sample Tenant', phone: '5550100', email: null }],
  };
  newJob.mockClear();
});

describe('the ground of a column', () => {
  it('does nothing with the switch off, or for somebody who may not make work', () => {
    const off = mountGround('off');
    fireEvent.click(screen.getByTestId('ground'));
    expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull();
    off.unmount();
    mountGround('test', false);
    fireEvent.click(screen.getByTestId('ground'));
    expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull();
    expect(calls.made).toEqual([]);
  });

  it('opens Jobber’s four tabs on a click on empty space, and not on a click on a visit', async () => {
    mountGround('test');
    fireEvent.click(screen.getByRole('button', { name: 'A visit card' }));
    expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull();

    fireEvent.click(screen.getByTestId('ground'));
    const window_ = await screen.findByRole('dialog', { name: 'New work' });
    expect(within(window_).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Job', 'Request', 'Task', 'Event']);
    expect(within(window_).getByRole('tab', { name: 'Job' }).getAttribute('aria-selected')).toBe('true');
    // Opening it reads the properties to choose from, of this app, and nothing else: no write, no provider.
    await waitFor(() => expect(calls.made.length).toBeGreaterThan(0));
    expect(
      calls.made.every(
        (call) => call.method === 'GET' && (call.path.startsWith('/api/v1/admin/properties?') || call.path.endsWith('/day/line-items')),
      ),
    ).toBe(true);
  });

  /** The office, 2026-12-02: "can you make this one moveable?" */
  it('moves with its top strip, stays on the screen, and opens in its place again next time', async () => {
    mountGround('test');
    fireEvent.click(screen.getByTestId('ground'));
    const window_ = await screen.findByRole('dialog', { name: 'New work' });
    const strip = within(window_).getByTestId('move-new-work');

    fireEvent.pointerDown(strip, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(strip, { clientX: 140, clientY: 130 });
    expect([window_.style.left, window_.style.top]).toEqual(['40px', '30px']);
    // Past the left and top edges of the screen it stops at them.
    fireEvent.pointerMove(strip, { clientX: -900, clientY: -900 });
    expect([window_.style.left, window_.style.top]).toEqual(['0px', '0px']);
    fireEvent.pointerMove(strip, { clientX: 150, clientY: 120 });
    fireEvent.pointerUp(strip);
    // Let go: the pointer moving over the strip moves nothing.
    fireEvent.pointerMove(strip, { clientX: 400, clientY: 400 });
    expect([window_.style.left, window_.style.top]).toEqual(['50px', '20px']);
    // Moving it made nothing and sent nothing.
    expect(writes()).toEqual([]);

    fireEvent.click(within(window_).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
    fireEvent.click(screen.getByTestId('ground'));
    const again = await screen.findByRole('dialog', { name: 'New work' });
    expect([again.style.left, again.style.top]).toEqual(['0px', '0px']);
  });

  /** Jobber's Job form (2026-12-01: "the ui should be the same especially the form"). */
  const pickProperty = async (window_: HTMLElement) => {
    fireEvent.click(within(window_).getByRole('combobox', { name: 'Client or address' }));
    fireEvent.click(await screen.findByRole('option', { name: /12 Sample St/ }));
    // Picked, and its list put away, before anything else is pressed.
    await waitFor(() => expect(within(window_).getByRole('combobox', { name: 'Client or address' }).textContent).toContain('12 Sample St'));
    await waitFor(() => expect(screen.queryByRole('option', { name: /12 Sample St/ })).toBeNull());
  };
  const addLineItem = async (window_: HTMLElement, name: RegExp) => {
    fireEvent.click(within(window_).getByRole('button', { name: 'Add Line Item' }));
    const list = await screen.findByRole('listbox', { name: "Jobber's products and services" });
    fireEvent.click(within(list).getByRole('button', { name }));
  };
  const titleBox = (window_: HTMLElement) => within(window_).getByRole('textbox', { name: 'Title' }) as HTMLInputElement;
  const jobSaves = () => writes().filter((call) => call.path.endsWith('/day/jobs'));
  /** Jobber has been asked whether Save can send: until then Save says it is checking. */
  const catalogRead = () => waitFor(() => expect(calls.made.some((call) => call.path.endsWith('/day/line-items'))).toBe(true));

  it("has Jobber's Job form, in its order, on the column's person and day", async () => {
    mountGround('live');
    const window_ = await openOn('Job');
    expect(within(window_).getByRole('combobox', { name: 'Client or address' }).textContent).toContain('Search client or address');
    expect(within(window_).getByPlaceholderText('Title')).toBeTruthy();
    for (const name of ['Add Instructions', 'Add Line Item', 'Assign', 'More Options', 'Save'])
      expect(within(window_).getByRole('button', { name })).toBeTruthy();
    expect(within(window_).getByText('Ada Lane')).toBeTruthy();
    expect(within(window_).getByLabelText('Start Date').textContent).toContain('Dec 1, 2026');
    expect(within(window_).getByLabelText('Start Date').getAttribute('title')).toContain('December 1, 2026');
    // It opens Anytime: no clock time, and no length asked for, since Jobber keeps none for one.
    expect(within(window_).getByRole('checkbox', { name: 'Anytime' }).getAttribute('aria-checked')).toBe('true');
    expect((within(window_).getByLabelText('Duration in hours') as HTMLInputElement).disabled).toBe(true);
    expect(within(window_).queryByLabelText('Start time')).toBeNull();
  });

  /** The office, 2026-12-02: "the duration in hours, why it is not changeable?" */
  it('takes a start time and a length once Anytime is unticked, and sends both; Anytime again sends neither', async () => {
    mountGround('live');
    const window_ = await openOn('Job');
    await pickProperty(window_);
    await catalogRead();
    await waitFor(() => expect(within(window_).getByRole('note').textContent).toMatch(/Only the client is required/));

    fireEvent.click(within(window_).getByRole('checkbox', { name: 'Anytime' }));
    const hours = within(window_).getByLabelText('Duration in hours') as HTMLInputElement;
    expect(hours.disabled).toBe(false);
    fireEvent.change(within(window_).getByLabelText('Start time'), { target: { value: '13:30' } });

    // A length that is not one is said, and nothing is sent.
    fireEvent.change(hours, { target: { value: '0' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    expect((await within(window_).findByRole('alert')).textContent).toMatch(/to the quarter hour/);
    expect(writes()).toEqual([]);

    fireEvent.change(hours, { target: { value: '2.5' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(jobSaves()).toHaveLength(1));
    expect(jobSaves()[0]!.body).toMatchObject({ date: '2026-12-01', startTime: '13:30', durationHours: 2.5 });
  });

  it('sends no clock time for Anytime, whatever length was typed before it was ticked again', async () => {
    mountGround('live');
    const window_ = await openOn('Job');
    await pickProperty(window_);
    await catalogRead();
    await waitFor(() => expect(within(window_).getByRole('note').textContent).toMatch(/Only the client is required/));
    fireEvent.click(within(window_).getByRole('checkbox', { name: 'Anytime' }));
    fireEvent.change(within(window_).getByLabelText('Duration in hours'), { target: { value: '99' } });
    fireEvent.click(within(window_).getByRole('checkbox', { name: 'Anytime' }));

    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(jobSaves()).toHaveLength(1));
    expect(jobSaves()[0]!.body).toMatchObject({ startTime: null, durationHours: 1 });
  });

  it('needs only the client: saves with no title and no line item, in one request to Jobber', async () => {
    mountGround('live');
    const window_ = await openOn('Job');
    await pickProperty(window_);
    await catalogRead();
    await waitFor(() => expect(within(window_).getByRole('note').textContent).toMatch(/Only the client is required/));

    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(jobSaves()).toHaveLength(1));
    expect(jobSaves()[0]!.body).toMatchObject({
      propertywareBuildingId: 'p1',
      propertywareUnitId: null,
      title: '',
      instructions: '',
      date: '2026-12-01',
      technicianId: ADA,
      inspectionType: null,
      lineItems: [],
    });
    expect(writes()).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
  });

  /** The office, 2026-12-16: a job made here, "especially inspection, it should be search in inspection page at the same time sync to jobber". */
  it('says what kind of inspection it is when one is chosen, and nothing when none is -- one request either way', async () => {
    mountGround('live');
    const window_ = await openOn('Job');
    await pickProperty(window_);
    await catalogRead();
    const kinds = within(window_).getByRole('group', { name: 'Kind' });
    expect(within(kinds).getByRole('button', { name: 'As the title says' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(kinds).getAllByRole('button').map((button) => button.textContent)).toEqual([
      'As the title says',
      'Occupied inspection',
      'Move-in inspection',
      'Move-out inspection',
      'Back-to-market inspection',
      'HVAC inspection',
    ]);

    fireEvent.click(within(kinds).getByRole('button', { name: 'Occupied inspection' }));
    expect(within(window_).getByRole('note').textContent).toMatch(/an inspection here at once/);
    await waitFor(() => expect(titleBox(window_).value).toBe('12 Sample St - Zone 2 - Occupied inspection'));

    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(jobSaves()).toHaveLength(1));
    expect(jobSaves()[0]!.body).toMatchObject({ title: '12 Sample St - Zone 2 - Occupied inspection', inspectionType: 'OCCUPIED' });
    expect(writes()).toHaveLength(1);
  });

  /** The office, 2026-12-29, with a visit of theirs beside the form: "can we auto fill the title? so that user cant type". */
  describe("an inspection's title", () => {
    const titlePartsReads = () => calls.made.filter((call) => call.path.endsWith('/job-title-parts'));

    it('is written from the address, its zone and the kind, as the office names one in Jobber, and cannot be typed in', async () => {
      mountGround('live');
      const window_ = await openOn('Job');
      await pickProperty(window_);
      await catalogRead();
      const kinds = within(window_).getByRole('group', { name: 'Kind' });
      // Other work is named by hand, and nothing is asked for it.
      expect(titleBox(window_).readOnly).toBe(false);
      fireEvent.change(titleBox(window_), { target: { value: 'Deliver the ladder' } });
      expect(titlePartsReads()).toEqual([]);

      fireEvent.click(within(kinds).getByRole('button', { name: 'Move-in inspection' }));
      await waitFor(() => expect(titleBox(window_).value).toBe('12 Sample St - Zone 2 - Move in inspection'));
      expect(titleBox(window_).readOnly).toBe(true);
      fireEvent.change(titleBox(window_), { target: { value: 'Typed over it' } });
      expect(titleBox(window_).value).toBe('12 Sample St - Zone 2 - Move in inspection');

      // Another kind rewrites it, from the one read of the address.
      fireEvent.click(within(kinds).getByRole('button', { name: 'Move-out inspection' }));
      expect(titleBox(window_).value).toBe('12 Sample St - Zone 2 - Move out inspection');
      expect(titlePartsReads().map((call) => call.path)).toEqual([`/api/v1/admin/properties/${server.propertyId}/job-title-parts`]);

      // Other work again: what was typed for it is back, and can be typed in.
      fireEvent.click(within(kinds).getByRole('button', { name: 'As the title says' }));
      expect(titleBox(window_).value).toBe('Deliver the ladder');
      expect(titleBox(window_).readOnly).toBe(false);
    });

    it('leaves the zone out for an address no tenancy names one for', async () => {
      server.titleParts = { address: '12 Sample St', zone: null };
      mountGround('live');
      const window_ = await openOn('Job');
      await pickProperty(window_);
      await catalogRead();
      fireEvent.click(within(window_).getByRole('button', { name: 'HVAC inspection' }));
      await waitFor(() => expect(titleBox(window_).value).toBe('12 Sample St - HVAC inspection'));
    });

    it('says so and sends nothing when the zone cannot be read', async () => {
      server.titlePartsRefused = 'The server could not be reached.';
      mountGround('live');
      const window_ = await openOn('Job');
      await pickProperty(window_);
      await catalogRead();
      fireEvent.click(within(window_).getByRole('button', { name: 'Occupied inspection' }));
      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
      expect((await within(window_).findByText(/The title could not be written: The server could not be reached\./)).textContent).toBeTruthy();
      expect(writes()).toEqual([]);
    });
  });

  it("lists Jobber's own line items with their prices, and sends their ids -- never a price", async () => {
    mountGround('live');
    const window_ = await openOn('Job');
    await pickProperty(window_);
    fireEvent.change(within(window_).getByPlaceholderText('Title'), { target: { value: 'The sink' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Add Instructions' }));
    fireEvent.change(within(window_).getByLabelText('Instructions'), { target: { value: 'Gate code 1234' } });
    await catalogRead();
    fireEvent.click(within(window_).getByRole('button', { name: 'Add Line Item' }));
    const list = await screen.findByRole('listbox', { name: "Jobber's products and services" });
    await waitFor(() => expect(within(list).getAllByRole('option')).toHaveLength(3));
    expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Move Out Inspection$75.00',
      'Filter ChangeOne filter$39.99',
      'Winterize House',
    ]);
    fireEvent.click(within(list).getByRole('button', { name: /Move Out Inspection/ }));
    fireEvent.click(within(list).getByRole('button', { name: /Filter Change/ }));
    await waitFor(() => expect(within(window_).getByRole('list', { name: 'Line items' }).textContent).toContain('Filter Change$39.99'));

    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(jobSaves()).toHaveLength(1));
    const { body } = jobSaves()[0]!;
    expect(body).toMatchObject({ title: 'The sink', instructions: 'Gate code 1234' });
    expect(body.lineItems).toEqual([
      { productOrServiceId: 'svc-moveout', quantity: 1 },
      { productOrServiceId: 'svc-filter', quantity: 1 },
    ]);
  });

  it('says what is missing instead of asking the server', async () => {
    mountGround('live');
    const window_ = await openOn('Job');
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    expect(within(window_).getByRole('alert').textContent).toBe('Choose the client or address.');
    expect(writes()).toEqual([]);
  });

  it('sends nothing while the server says it cannot, and says why', async () => {
    server.catalog = { items: [], canSend: false, reason: 'Sending a job to Jobber from here is switched off on this server. Use More Options.' };
    // In `test` the window has its own note as well, about tasks and events.
    mountGround('test');
    const window_ = await openOn('Job');
    await pickProperty(window_);
    await catalogRead();
    await waitFor(() =>
      expect(within(window_).getAllByRole('note').some((note) => /switched off on this server/.test(note.textContent ?? ''))).toBe(true),
    );
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(window_).getByRole('alert').textContent).toMatch(/switched off on this server/));
    expect(writes()).toEqual([]);
  });

  /** The office, 2026-12-15, with Jobber's map: "it shows the icon in map ... when i change the date the icon stays". */
  it("tells the map where the address chosen is, with the form's own day, time and person, and nothing once it is closed", async () => {
    mountGround('live');
    const window_ = await openOn('Job');
    expect(drafts.get()).toBeNull();
    await pickProperty(window_);
    await waitFor(() =>
      expect(drafts.get()).toEqual({ buildingId: 'p1', label: '12 Sample St', date: '2026-12-01', startTime: null, person: 'Ada Lane' }),
    );
    // The label follows the form, not the day the calendar shows.
    fireEvent.click(within(window_).getByRole('checkbox', { name: 'Anytime' }));
    fireEvent.change(within(window_).getByLabelText('Start time'), { target: { value: '06:45' } });
    await waitFor(() => expect(drafts.get()).toMatchObject({ startTime: '06:45' }));
    // No request was made for any of it: the map already knows where the property is.
    expect(writes()).toEqual([]);

    fireEvent.click(within(window_).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(drafts.get()).toBeNull());
  });

  it('stays open, with what was typed, while another day is shown and the toolbar is used', async () => {
    const view = mountGround('live');
    const window_ = await openOn('Job');
    await pickProperty(window_);
    fireEvent.change(within(window_).getByPlaceholderText('Title'), { target: { value: 'Fix the gate latch' } });

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Next day' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next day' }));
    view.showAnotherDay();
    expect(screen.queryByTestId('ground')).toBeNull();

    const still = screen.getByRole('dialog', { name: 'New work' });
    expect((within(still).getByPlaceholderText('Title') as HTMLInputElement).value).toBe('Fix the gate latch');
    expect(drafts.get()).toMatchObject({ buildingId: 'p1', date: '2026-12-01' });
  });

  /** The office, 2026-12-16: "i dont want to synch jobber with this test ... i wanna just this modal". */
  it('opens with Send to Jobber ticked; unticked, Save keeps the job in this app and asks nothing of Jobber', async () => {
    mountGround('live');
    const window_ = await openOn('Job');
    await pickProperty(window_);
    fireEvent.change(within(window_).getByPlaceholderText('Title'), { target: { value: 'Fix the gate latch' } });
    const toJobber = within(window_).getByRole('checkbox', { name: 'Send to Jobber' });
    expect(toJobber.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(toJobber);
    expect(within(window_).getByRole('note').textContent).toMatch(/in this app only.*Nothing is sent to Jobber/);
    // Jobber's price list is not part of a job Jobber never has.
    expect(within(window_).getByRole('button', { name: 'Add Line Item' }).closest('.hidden')).not.toBeNull();

    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.path).toBe('/api/v1/admin/schedule/jobs');
    expect(writes()[0]!.body).toEqual({
      requestKey: expect.any(String),
      propertywareBuildingId: 'p1',
      propertywareUnitId: null,
      title: 'Fix the gate latch',
      instructions: '',
      date: '2026-12-01',
      startTime: null,
      durationHours: 1,
      technicianId: ADA,
    });
    expect(jobSaves()).toEqual([]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
  });

  /** The office, 2026-12-17, with Jobber's windows: "add new client an their address the same how as jobber works". */
  it('makes a client and address from "Create client or address", books the job at it, and keeps that job here: Jobber has no such client', async () => {
    mountGround('live');
    const window_ = await openOn('Job');
    fireEvent.click(within(window_).getByRole('combobox', { name: 'Client or address' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Create client or address' }));
    fireEvent.change(await screen.findByLabelText('Company name'), { target: { value: 'Sample Supply Co' } });
    fireEvent.change(screen.getByLabelText('Property street 1'), { target: { value: '100 Sample Store Rd' } });
    fireEvent.change(screen.getByLabelText('Property city'), { target: { value: 'Testville' } });
    fireEvent.change(screen.getByLabelText('Property state'), { target: { value: 'TX' } });
    fireEvent.change(screen.getByLabelText('Property ZIP code'), { target: { value: '00000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    // The new place is the window's client, and the window is still open with what it held.
    await waitFor(() => expect(within(window_).getByRole('combobox', { name: 'Client or address' }).textContent).toContain('Sample Supply Co'));
    expect(writes().map((call) => call.path)).toEqual(['/api/v1/admin/clients']);
    const toJobber = within(window_).getByRole('checkbox', { name: 'Send to Jobber' });
    expect(toJobber.getAttribute('aria-checked')).toBe('false');
    expect(toJobber.hasAttribute('disabled')).toBe(true);
    expect(within(window_).getByRole('note').textContent).toContain('is not in Jobber');

    // The place's units have been read: until then Save says it is checking the property.
    await waitFor(() => expect(calls.made.some((call) => call.path.includes('place-1') && call.path.includes('/units'))).toBe(true));
    await waitFor(() => expect(within(window_).getByRole('note').textContent).toContain('is not in Jobber'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]!.path).toBe('/api/v1/admin/schedule/jobs');
    expect(writes()[1]!.body).toMatchObject({ propertywareBuildingId: 'place-1', technicianId: ADA });
    expect(jobSaves()).toEqual([]);
  });

  /** The office, 2026-12-17: "jobber has a list of address ... once selecting an address, it will auto populate here". */
  it('lists an address saved in Jobber in the search, and choosing it makes it a place here and the window’s client', async () => {
    server.jobberAddresses = [{ jobberPropertyId: 'jp-1', clientName: 'Sample Depot', address: '200 Sample Depot Ln, Testville, TX 00000' }];
    mountGround('live');
    const window_ = await openOn('Job');
    fireEvent.click(within(window_).getByRole('combobox', { name: 'Client or address' }));
    fireEvent.change(await screen.findByPlaceholderText('Search name, address, or city…'), { target: { value: 'sample depot' } });
    fireEvent.click(await screen.findByRole('option', { name: /Sample Depot · 200 Sample Depot Ln/ }));

    await waitFor(() => expect(within(window_).getByRole('combobox', { name: 'Client or address' }).textContent).toContain('Sample Depot'));
    expect(writes()).toEqual([
      { path: '/api/v1/admin/clients/from-jobber', method: 'POST', body: { requestKey: expect.any(String), jobberPropertyId: 'jp-1' } },
    ]);
    // Read from this app's copy: nothing was asked of Jobber's own routes for it.
    expect(calls.made.some((call) => call.path.includes('/admin/jobber-addresses?search=sample'))).toBe(true);
  });

  /** The office, 2026-12-18, with Jobber's search under "1111 Gray St": "it will say assign this address to a client". */
  it('lists an address nobody has yet under the search as "Assign this address to a client", and choosing it opens the clients with it filled in', async () => {
    server.suggested = [{ name: null, street1: '300 Sample Elm St', city: 'Testville', state: 'TX', postalCode: '00000' }];
    mountGround('live');
    const window_ = await openOn('Job');
    fireEvent.click(within(window_).getByRole('combobox', { name: 'Client or address' }));
    const box = await screen.findByPlaceholderText('Search name, address, or city…');
    // A name asks nothing outside: only what reads as an address does.
    fireEvent.change(box, { target: { value: 'sample depot' } });
    await waitFor(() => expect(calls.made.some((call) => call.path.includes('/admin/jobber-addresses?search=sample'))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls.made.some((call) => call.path.includes('/addresses/suggest'))).toBe(false);

    fireEvent.change(box, { target: { value: '300 sample elm' } });
    const option = await screen.findByRole('option', { name: /300 Sample Elm St, Testville, TX 00000/ });
    expect(option.textContent).toContain('Assign this address to a client');
    expect(calls.made.filter((call) => call.path.includes('/addresses/suggest'))).toHaveLength(1);
    fireEvent.click(option);

    expect(await screen.findByRole('heading', { name: 'Select or create a client' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create new client' }));
    expect((screen.getByLabelText('Property street 1') as HTMLInputElement).value).toBe('300 Sample Elm St');
    expect((screen.getByLabelText('Property city') as HTMLInputElement).value).toBe('Testville');
    expect(writes()).toEqual([]);
  });

  it('saves here while the server cannot send to Jobber, once Send to Jobber is unticked', async () => {
    server.catalog = { items: [], canSend: false, reason: 'Sending a job to Jobber from here is switched off on this server. Use More Options.' };
    mountGround('test');
    const window_ = await openOn('Job');
    await pickProperty(window_);
    await catalogRead();
    fireEvent.click(within(window_).getByRole('checkbox', { name: 'Send to Jobber' }));

    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.path).toBe('/api/v1/admin/schedule/jobs');
  });

  it('sends a property with more than one unit to More Options, where the unit is chosen', async () => {
    server.units = [
      { id: 'u1', isActive: true },
      { id: 'u2', isActive: true },
    ];
    mountGround('live');
    const window_ = await openOn('Job');
    await pickProperty(window_);
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(window_).getByRole('alert').textContent).toMatch(/more than one unit/));
    expect(writes()).toEqual([]);
  });

  it('uses the one unit a property has', async () => {
    server.units = [
      { id: 'u1', isActive: true },
      { id: 'u-old', isActive: false },
    ];
    mountGround('live');
    const window_ = await openOn('Job');
    await pickProperty(window_);
    await catalogRead();
    await waitFor(() => expect(calls.made.some((call) => call.path.endsWith('/units?page=1&pageSize=100'))).toBe(true));
    await waitFor(() => expect(within(window_).getByRole('note').textContent).toMatch(/Only the client is required/));
    // A press while the units are still being read says so; it saves once they are in.
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(window_).queryByRole('alert')).toBeNull());
    if (!jobSaves().length && within(window_).queryByRole('button', { name: 'Save' }))
      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(jobSaves()).toHaveLength(1));
    expect(jobSaves()[0]!.body.propertywareUnitId).toBe('u1');
  });

  it('keeps one key for the job, so a second Save after a refusal cannot make a second one in Jobber', async () => {
    server.refuse = 'This property is not linked to a property in Jobber yet.';
    mountGround('live');
    const window_ = await openOn('Job');
    await pickProperty(window_);
    await catalogRead();
    await waitFor(() => expect(within(window_).getByRole('note').textContent).toMatch(/Only the client is required/));
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    expect((await within(window_).findByRole('alert')).textContent).toBe('This property is not linked to a property in Jobber yet.');
    server.refuse = null;
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(jobSaves()).toHaveLength(2));
    expect(jobSaves()[0]!.body.requestKey).toBe(jobSaves()[1]!.body.requestKey);
  });

  it('hands what was typed to the New job window from More Options, with the inspections its lines name, and sends nothing', async () => {
    mountGround('live');
    const window_ = await openOn('Job');
    await pickProperty(window_);
    fireEvent.change(within(window_).getByPlaceholderText('Title'), { target: { value: 'The sink' } });
    await catalogRead();
    await addLineItem(window_, /Move Out Inspection/);
    fireEvent.click(within(window_).getByRole('button', { name: 'More Options' }));
    expect(newJob).toHaveBeenCalledWith(
      '2026-12-01',
      ADA,
      expect.objectContaining({ propertyId: 'p1', title: 'The sink', inspectionTypes: ['MOVE_OUT'], technicianId: ADA }),
    );
    expect(writes()).toEqual([]);
  });

  /** Import WO (2026-12-02: "can we add import WO button, and the data came from the work order page"). */
  const openImport = async (window_: HTMLElement) => {
    fireEvent.click(within(window_).getByRole('button', { name: 'Import WO' }));
    return screen.findByRole('listbox', { name: 'Work orders' });
  };

  it('reads the work orders only once Import WO is opened, and says which is already in Jobber', async () => {
    mountGround('live');
    const window_ = await openOn('Job');
    await catalogRead();
    expect(calls.made.some((call) => call.path.includes('/admin/inspections'))).toBe(false);

    const list = await openImport(window_);
    expect(calls.made.filter((call) => call.path.includes('/admin/inspections?')).map((call) => call.path)).toEqual([
      '/api/v1/admin/inspections?page=1&pageSize=20&source=WORK_ORDER',
    ]);
    const options = within(list).getAllByRole('option').map((option) => option.textContent);
    expect(options[0]).toBe('#4483312 Sample St');
    expect(options[1]).toContain('#448349 Example Ave');
    expect(options[1]).toContain('Already in Jobber');
  });

  /** The office, 2026-12-03: "make it load more as you scroll". */
  it('reads the next work orders when the list is scrolled to its end or the button is pressed, a page a time, until there are no more', async () => {
    server.workOrders = Array.from({ length: 45 }, (_, index) => ({
      id: `wo-${index}`,
      workOrderNumber: 50_000 - index,
      propertywareBuilding: { id: 'p1', name: 'A', addressLine1: `${index} Invented Way` },
      propertywareUnit: null,
      jobberSchedule: null,
    }));
    mountGround('live');
    const window_ = await openOn('Job');
    const list = await openImport(window_);
    const pages = () => calls.made.filter((call) => call.path.includes('/admin/inspections?')).map((call) => call.path.match(/page=(\d+)/)![1]);

    expect(within(list).getAllByRole('option')).toHaveLength(20);
    expect(within(list).getByRole('button', { name: 'Showing 20 of 45. Show more' })).toBeTruthy();
    expect(pages()).toEqual(['1']);

    // Scrolled to the end: the next twenty, in one request.
    fireEvent.scroll(list);
    await waitFor(() => expect(within(list).getAllByRole('option')).toHaveLength(40));
    expect(pages()).toEqual(['1', '2']);

    // The button does the same, for a keyboard and for a list too short to scroll.
    fireEvent.click(within(list).getByRole('button', { name: 'Showing 40 of 45. Show more' }));
    await waitFor(() => expect(within(list).getAllByRole('option')).toHaveLength(45));
    expect(within(list).getAllByRole('option').at(-1)!.textContent).toContain('#49956');

    // All of them: nothing more is offered, and scrolling asks for nothing.
    expect(within(list).queryByRole('button', { name: /Show more/ })).toBeNull();
    fireEvent.scroll(list);
    fireEvent.scroll(list);
    expect(pages()).toEqual(['1', '2', '3']);
  });

  it("fills the form from a work order: its property and unit, the job named as Jobber's, the instructions as the office writes them", async () => {
    mountGround('live');
    const window_ = await openOn('Job');
    await catalogRead();
    const list = await openImport(window_);
    fireEvent.click(within(list).getByRole('button', { name: /#44833/ }));

    await waitFor(() =>
      expect((within(window_).getByPlaceholderText('Title') as HTMLInputElement).value).toBe('12 Sample St - Zone 4 - General Maintenance - #44833'),
    );
    expect((within(window_).getByLabelText('Instructions') as HTMLTextAreaElement).value).toBe('The unit will not kick on. - Sample Tenant - 5550100');
    expect(within(window_).getByRole('combobox', { name: 'Client or address' }).textContent).toContain('12 Sample St');
    expect(within(window_).getByText('From work order #44833')).toBeTruthy();
    // One read of the work order, and nothing saved or sent by importing.
    expect(calls.made.filter((call) => call.path.endsWith('/work-order')).map((call) => call.path)).toEqual([
      '/api/v1/admin/inspections/insp-wo-1/work-order',
    ]);
    expect(writes()).toEqual([]);

    await waitFor(() => expect(within(window_).getByRole('note').textContent).toMatch(/Only the client is required/));
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(window_).queryByRole('alert')).toBeNull());
    if (!jobSaves().length && within(window_).queryByRole('button', { name: 'Save' }))
      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(jobSaves()).toHaveLength(1));
    expect(jobSaves()[0]!.body).toMatchObject({
      propertywareBuildingId: 'p-wo',
      // The work order's own unit, not a guess from how many the property has.
      propertywareUnitId: 'u-wo',
      title: '12 Sample St - Zone 4 - General Maintenance - #44833',
      instructions: 'The unit will not kick on. - Sample Tenant - 5550100',
    });
  });

  /** The office, 2026-12-03: "can e also imort the gate code, lockbox and key information from pW?? put it in instruction". */
  it("adds the building's gate code, lockbox code and key information under the contact -- one read, of that building, and nothing else from it", async () => {
    server.access = [
      { name: 'Key Information - anything we need to know', label: 'Key information', value: 'Two keys, in the lockbox' },
      { name: 'Lockbox Code', label: 'Lockbox Code', value: '0000' },
      { name: 'Gated Community? Gate Code?', label: 'Gate code', value: '#1111' },
      // Not asked for, so not carried to the visit.
      { name: 'Alarm System Code', label: 'Alarm System Code', value: '2222' },
    ];
    mountGround('live');
    const window_ = await openOn('Job');
    await catalogRead();
    const list = await openImport(window_);
    fireEvent.click(within(list).getByRole('button', { name: /#44833/ }));

    const wanted =
      'The unit will not kick on. - Sample Tenant - 5550100\nGate Code: #1111\nLockbox Code: 0000\nKey Information: Two keys, in the lockbox';
    await waitFor(() => expect((within(window_).getByLabelText('Instructions') as HTMLTextAreaElement).value).toBe(wanted));
    expect(calls.made.filter((call) => call.path.endsWith('/private-details')).map((call) => call.path)).toEqual([
      '/api/v1/admin/properties/p-wo/private-details',
    ]);
    expect(within(window_).queryByTestId('access-not-added')).toBeNull();
    expect(writes()).toEqual([]);
  });

  it('leaves out a field Propertyware has nothing for, and one the office left as a placeholder', async () => {
    server.access = [
      { name: 'Lockbox Code', label: 'Lockbox Code', value: 'N/A' },
      { name: 'Gated Community? Gate Code?', label: 'Gate code', value: '#1111' },
    ];
    mountGround('live');
    const window_ = await openOn('Job');
    const list = await openImport(window_);
    fireEvent.click(within(list).getByRole('button', { name: /#44833/ }));
    await waitFor(() =>
      expect((within(window_).getByLabelText('Instructions') as HTMLTextAreaElement).value).toBe(
        'The unit will not kick on. - Sample Tenant - 5550100\nGate Code: #1111',
      ),
    );
  });

  it('still brings the work order in when the access fields are refused, and says they were not added', async () => {
    server.accessRefused = 'You do not have permission to do that.';
    mountGround('live');
    const window_ = await openOn('Job');
    const list = await openImport(window_);
    fireEvent.click(within(list).getByRole('button', { name: /#44833/ }));

    await waitFor(() =>
      expect((within(window_).getByLabelText('Instructions') as HTMLTextAreaElement).value).toBe('The unit will not kick on. - Sample Tenant - 5550100'),
    );
    expect(within(window_).getByTestId('access-not-added').textContent).toBe(
      'The gate code, lockbox code and key information were not added: You do not have permission to do that.',
    );
    expect(within(window_).getByText('From work order #44833')).toBeTruthy();
  });

  /** The office, 2026-12-03: "create a job button then it goes to calendar make it manual first". */
  it('opens filled from the work order the Schedule is holding, with one read of it, and lets it go once its job is saved', async () => {
    holding.order = server.workOrders[0];
    mountGround('live');
    const window_ = await openOn('Job');

    await waitFor(() =>
      expect((within(window_).getByPlaceholderText('Title') as HTMLInputElement).value).toBe('12 Sample St - Zone 4 - General Maintenance - #44833'),
    );
    expect((within(window_).getByLabelText('Instructions') as HTMLTextAreaElement).value).toBe('The unit will not kick on. - Sample Tenant - 5550100');
    expect(within(window_).getByText('From work order #44833')).toBeTruthy();
    // The person and the day are the column that was clicked: chosen by hand.
    expect(within(window_).getByText('Ada Lane')).toBeTruthy();
    expect(calls.made.filter((call) => call.path.endsWith('/work-order'))).toHaveLength(1);
    // The work orders' list was never opened, so it was never read; and nothing is sent by opening.
    expect(calls.made.some((call) => call.path.includes('/admin/inspections?'))).toBe(false);
    expect(writes()).toEqual([]);
    expect(holding.clear).not.toHaveBeenCalled();

    await catalogRead();
    await waitFor(() => expect(within(window_).getByRole('note').textContent).toMatch(/Only the client is required/));
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(jobSaves()).toHaveLength(1));
    expect(jobSaves()[0]!.body).toMatchObject({ propertywareBuildingId: 'p-wo', propertywareUnitId: 'u-wo', technicianId: ADA, date: '2026-12-01' });
    await waitFor(() => expect(holding.clear).toHaveBeenCalledTimes(1));
  });

  it('keeps holding the work order when Save is refused', async () => {
    holding.order = server.workOrders[0];
    server.refuse = 'This property is not linked to a property in Jobber yet. Make the job in Jobber, or link it first.';
    mountGround('live');
    const window_ = await openOn('Job');
    await waitFor(() => expect(within(window_).getByText('From work order #44833')).toBeTruthy());
    await catalogRead();
    await waitFor(() => expect(within(window_).getByRole('note').textContent).toMatch(/Only the client is required/));
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    expect((await within(window_).findByRole('alert')).textContent).toMatch(/not linked to a property in Jobber/);
    expect(holding.clear).not.toHaveBeenCalled();
  });

  it('says so when the work order cannot be read, and leaves the form as it was', async () => {
    server.workOrderRefused = 'This inspection did not come from a work order.';
    mountGround('live');
    const window_ = await openOn('Job');
    fireEvent.change(within(window_).getByPlaceholderText('Title'), { target: { value: 'Mine' } });
    const list = await openImport(window_);
    fireEvent.click(within(list).getByRole('button', { name: /#44833/ }));
    expect((await within(window_).findByRole('alert')).textContent).toBe('This inspection did not come from a work order.');
    expect((within(window_).getByPlaceholderText('Title') as HTMLInputElement).value).toBe('Mine');
  });

  /** The Request tab (the office, 2026-12-02, of the tab that only said "coming next": "build this"). */
  const requestSaves = () => writes().filter((call) => call.path.endsWith('/day/requests'));

  it("has Jobber's Request form on the column's person and day: no line items and no Import WO", async () => {
    mountGround('live');
    const window_ = await openOn('Request');
    expect(within(window_).getByRole('combobox', { name: 'Client or address' }).textContent).toContain('Search client or address');
    expect(within(window_).getByPlaceholderText('Title')).toBeTruthy();
    for (const name of ['Add Instructions', 'Assign', 'Save']) expect(within(window_).getByRole('button', { name })).toBeTruthy();
    for (const name of ['Add Line Item', 'Import WO']) expect(within(window_).queryByRole('button', { name })).toBeNull();
    expect(within(window_).getByText('Ada Lane')).toBeTruthy();
    expect(within(window_).getByLabelText('Start Date').textContent).toContain('Dec 1, 2026');
    expect(within(window_).getByLabelText('Start Date').getAttribute('title')).toContain('December 1, 2026');
    expect((within(window_).getByLabelText('Duration in hours') as HTMLInputElement).disabled).toBe(true);
    // There is no bigger window for a request yet.
    expect((within(window_).getByRole('button', { name: 'More Options' }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(within(window_).getByRole('note').textContent).toMatch(/does not show assessments yet/));
  });

  it('needs only the client: saves a request in one request to Jobber, and makes no job', async () => {
    mountGround('live');
    const window_ = await openOn('Request');
    await pickProperty(window_);
    await catalogRead();
    await waitFor(() => expect(within(window_).getByRole('note').textContent).toMatch(/Only the client is required/));

    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(requestSaves()).toHaveLength(1));
    expect(requestSaves()[0]!.body).toMatchObject({
      propertywareBuildingId: 'p1',
      propertywareUnitId: null,
      title: '',
      instructions: '',
      date: '2026-12-01',
      technicianId: ADA,
    });
    expect(requestSaves()[0]!.body.lineItems).toBeUndefined();
    expect(writes()).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
  });

  it('sends a start time and a length for the assessment once Anytime is unticked', async () => {
    mountGround('live');
    const window_ = await openOn('Request');
    await pickProperty(window_);
    await catalogRead();
    await waitFor(() => expect(within(window_).getByRole('note').textContent).toMatch(/Only the client is required/));
    fireEvent.click(within(window_).getByRole('checkbox', { name: 'Anytime' }));
    fireEvent.change(within(window_).getByLabelText('Start time'), { target: { value: '08:15' } });
    fireEvent.change(within(window_).getByLabelText('Duration in hours'), { target: { value: '0.75' } });

    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(requestSaves()).toHaveLength(1));
    expect(requestSaves()[0]!.body).toMatchObject({ startTime: '08:15', durationHours: 0.75 });
  });

  it('sends the title and the instructions typed, and nobody when the person is taken off', async () => {
    mountGround('live');
    const window_ = await openOn('Request');
    await pickProperty(window_);
    await catalogRead();
    fireEvent.change(within(window_).getByPlaceholderText('Title'), { target: { value: ' Leak under the sink ' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Add Instructions' }));
    fireEvent.change(within(window_).getByLabelText('Instructions'), { target: { value: 'Gate code on file' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Remove Ada Lane' }));
    await waitFor(() => expect(within(window_).getByRole('note').textContent).toMatch(/Only the client is required/));

    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(requestSaves()).toHaveLength(1));
    expect(requestSaves()[0]!.body).toMatchObject({ title: 'Leak under the sink', instructions: 'Gate code on file', technicianId: null });
  });

  it('says what is missing instead of asking the server, and asks which unit of several', async () => {
    server.units = [
      { id: 'u1', isActive: true, name: 'Unit A' },
      { id: 'u2', isActive: true, name: 'Unit B' },
    ];
    mountGround('live');
    const window_ = await openOn('Request');
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    expect((await within(window_).findByRole('alert')).textContent).toBe('Choose the client or address.');

    await pickProperty(window_);
    await catalogRead();
    const unit = await within(window_).findByRole('combobox', { name: 'Unit' });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(window_).getByRole('alert').textContent).toBe('This property has more than one unit. Choose the unit.'));
    expect(writes()).toEqual([]);

    fireEvent.click(unit);
    fireEvent.click(await screen.findByRole('option', { name: 'Unit B' }));
    await waitFor(() => expect(within(window_).queryByRole('alert')).toBeNull());
    await waitFor(() => expect(screen.queryByRole('option', { name: 'Unit B' })).toBeNull());
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(requestSaves()).toHaveLength(1));
    expect(requestSaves()[0]!.body.propertywareUnitId).toBe('u2');
  });

  it('sends nothing while the server says it cannot, and says why', async () => {
    server.catalog = { items: [], canSend: false, reason: 'Sending a job to Jobber from here is switched off on this server. Use More Options.' };
    mountGround('test');
    const window_ = await openOn('Request');
    await pickProperty(window_);
    // In `test` the window has its own note as well, about tasks and events.
    await waitFor(() =>
      expect(
        within(window_)
          .getAllByRole('note')
          .some((note) => /Sending a request to Jobber from here is switched off/.test(note.textContent ?? '')),
      ).toBe(true),
    );
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    expect((await within(window_).findByRole('alert')).textContent).toMatch(/Make it in Jobber/);
    expect(writes()).toEqual([]);
  });

  it('keeps one key for the request, so a second Save after a refusal cannot make a second one in Jobber', async () => {
    server.refuse = 'This property is not linked to a property in Jobber yet. Make the request in Jobber, or link it first.';
    mountGround('live');
    const window_ = await openOn('Request');
    await pickProperty(window_);
    await catalogRead();
    await waitFor(() => expect(within(window_).getByRole('note').textContent).toMatch(/Only the client is required/));
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    expect((await within(window_).findByRole('alert')).textContent).toMatch(/not linked to a property in Jobber/);
    // Refused: the window stays, with what was typed.
    expect(screen.getByRole('dialog', { name: 'New work' })).toBeTruthy();

    server.refuse = null;
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(requestSaves()).toHaveLength(2));
    expect(requestSaves()[1]!.body.requestKey).toBe(requestSaves()[0]!.body.requestKey);
  });
});

describe('a task', () => {
  it('starts on the column’s person and day, Anytime, an hour, and saves with one request', async () => {
    mountGround('test');
    const window_ = await openOn('Task');
    expect(within(window_).getByText('Ada Lane')).toBeTruthy();
    expect(within(window_).getByRole('checkbox', { name: 'Anytime' }).getAttribute('aria-checked')).toBe('true');
    expect((within(window_).getByLabelText('Duration in hours') as HTMLInputElement).value).toBe('1');

    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Deliver the tall ladder' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Add Instructions' }));
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Instructions' }), { target: { value: 'To the north gate' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({
      path: `${JOBBER}/day/items`,
      method: 'POST',
      body: {
        kind: 'TASK',
        title: 'Deliver the tall ladder',
        details: 'To the north gate',
        date: '2026-12-01',
        startTime: null,
        durationHours: 1,
        technicianIds: [ADA],
      },
    });
    expect(writes()[0]?.body.requestKey).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
  });

  /** The office, 2026-12-03, of the Task tab: "add address here". */
  it('takes an address from the properties, sends which property it is, and can take it off again', async () => {
    server.propertyId = '60000000-0000-4000-8000-000000000001';
    mountGround('test');
    const window_ = await openOn('Task');
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Pick up the keys' } });
    const address = () => within(window_).getByRole('combobox', { name: 'Address' });
    expect(address().textContent).toContain('Search address (optional)');

    fireEvent.click(address());
    fireEvent.click(await screen.findByRole('option', { name: /12 Sample St/ }));
    await waitFor(() => expect(address().textContent).toContain('12 Sample St'));
    await waitFor(() => expect(screen.queryByRole('option', { name: /12 Sample St/ })).toBeNull());

    // Taken off again, and put back.
    fireEvent.click(address());
    fireEvent.click(await screen.findByRole('option', { name: 'No address' }));
    await waitFor(() => expect(address().textContent).toContain('Search address (optional)'));
    await waitFor(() => expect(screen.queryByRole('option', { name: 'No address' })).toBeNull());
    fireEvent.click(address());
    fireEvent.click(await screen.findByRole('option', { name: /12 Sample St/ }));
    await waitFor(() => expect(address().textContent).toContain('12 Sample St'));

    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body).toMatchObject({ kind: 'TASK', title: 'Pick up the keys', propertywareBuildingId: '60000000-0000-4000-8000-000000000001' });
    // The property is named; its address is the server's to write.
    expect(writes()[0]!.body.address).toBeUndefined();
  });

  // The office, 2026-12-29, of a "Pick up Materials" task at a Home Depot whose address was typed with two digits swapped.
  it('takes a supply store from the office’s list, sends which store it is, and is at a store or an address, not both', async () => {
    const STORE = '70000000-0000-4000-8000-000000000001';
    server.propertyId = '60000000-0000-4000-8000-000000000001';
    server.stores = [
      { id: STORE, name: 'The Home Depot', addressLine1: '18251 Gulf Freeway', city: 'Webster', state: 'TX', postalCode: '77598', phone: null, latitude: 29.557247, longitude: -95.153021 },
      { id: '70000000-0000-4000-8000-000000000002', name: 'The Home Depot', addressLine1: '1100 Lumpkin Road', city: 'Houston', state: 'TX', postalCode: '77043', phone: null, latitude: 29.788268, longitude: -95.558251 },
    ];
    mountGround('test');
    const window_ = await openOn('Task');
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Pick up Materials' } });
    const store = await within(window_).findByRole('combobox', { name: 'Store' });
    const address = () => within(window_).getByRole('combobox', { name: 'Address' });

    // An address first: picking the store takes it off.
    fireEvent.click(address());
    fireEvent.click(await screen.findByRole('option', { name: /12 Sample St/ }));
    await waitFor(() => expect(address().textContent).toContain('12 Sample St'));
    fireEvent.click(store);
    fireEvent.click(await screen.findByRole('option', { name: /18251 Gulf Freeway, Webster/ }));
    await waitFor(() => expect(store.textContent).toContain('18251 Gulf Freeway'));
    expect(address().textContent).toContain('Search address (optional)');

    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body).toMatchObject({ kind: 'TASK', title: 'Pick up Materials', supplyStoreId: STORE, propertywareBuildingId: null });
    // The store is named; its address and its place are the server's to write.
    expect(writes()[0]!.body.address).toBeUndefined();
  });

  it('offers no store where the office has no list, and none on an event', async () => {
    mountGround('test');
    const window_ = await openOn('Task');
    await waitFor(() => expect(within(window_).getByRole('combobox', { name: 'Address' })).toBeTruthy());
    expect(within(window_).queryByRole('combobox', { name: 'Store' })).toBeNull();
  });

  it('needs no address: a task without one says so to the server, and an event is never asked for one', async () => {
    mountGround('test');
    const window_ = await openOn('Task');
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Call the vendor' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body.propertywareBuildingId).toBeNull();
  });

  /** The office, 2026-12-08: "add an option to track time too on this task, just a checkbox". */
  it('tracks no time until Track time is ticked, and says a photo is needed before it is completed', async () => {
    mountGround('test');
    const window_ = await openOn('Task');
    expect(within(window_).getByRole('checkbox', { name: 'Track time' }).getAttribute('aria-checked')).toBe('false');
    const proof = within(window_).getByTestId('task-proof').textContent;
    expect(proof).toContain('It needs a photo');
    expect(proof).not.toContain('its time runs');
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Call the vendor' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body.trackTime).toBe(false);
  });

  it('sends Track time once it is ticked, says how the time is kept, and can be unticked again', async () => {
    mountGround('test');
    const window_ = await openOn('Task');
    const track = () => within(window_).getByRole('checkbox', { name: 'Track time' });
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Clear the gutters' } });
    fireEvent.click(track());
    expect(track().getAttribute('aria-checked')).toBe('true');
    expect(within(window_).getByTestId('task-proof').textContent).toContain('its time runs until it is completed');
    fireEvent.click(track());
    expect(track().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(track());
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body).toMatchObject({ kind: 'TASK', title: 'Clear the gutters', trackTime: true });
  });

  it('takes a time, a length and more people', async () => {
    mountGround('test');
    const window_ = await openOn('Task');
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Pick up keys' } });
    fireEvent.click(within(window_).getByRole('checkbox', { name: 'Anytime' }));
    fireEvent.change(within(window_).getByLabelText('Start time'), { target: { value: '14:30' } });
    fireEvent.change(within(window_).getByLabelText('Duration in hours'), { target: { value: '1.5' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Assign' }));
    const list = await screen.findByRole('listbox', { name: 'Technicians' });
    fireEvent.click(await within(list).findByRole('button', { name: /Ben Sample/ }));
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({ startTime: '14:30', durationHours: 1.5, technicianIds: [ADA, BEN] });
  });

  it('refuses no title and no length here, without asking the server', async () => {
    mountGround('test');
    const window_ = await openOn('Task');
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    expect((await within(window_).findByRole('alert')).textContent).toContain('Give it a title.');
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Pick up keys' } });
    fireEvent.change(within(window_).getByLabelText('Duration in hours'), { target: { value: '0' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(window_).getByRole('alert').textContent).toContain('How long, in hours.'));
    expect(writes()).toEqual([]);
  });

  it('keeps one key for the form, so a second Save after a refusal cannot make a second task', async () => {
    server.refuse = 'It could not be reached.';
    mountGround('test');
    const window_ = await openOn('Task');
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Pick up keys' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    expect((await within(window_).findByRole('alert')).textContent).toContain('It could not be reached.');
    server.refuse = null;
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]?.body.requestKey).toBe(writes()[0]?.body.requestKey);
  });
});

describe('an event', () => {
  it('has no address to give: it is nowhere in particular', async () => {
    mountGround('test');
    const window_ = await openOn('Event');
    expect(within(window_).queryByRole('combobox', { name: 'Address' })).toBeNull();
  });

  it('has no Track time and asks for no photo: nobody does an event', async () => {
    mountGround('test');
    const window_ = await openOn('Event');
    expect(within(window_).queryByRole('checkbox', { name: 'Track time' })).toBeNull();
    expect(within(window_).queryByTestId('task-proof')).toBeNull();
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Team meeting' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body.trackTime).toBe(false);
  });

  it('has no Assign: it is for everyone', async () => {
    mountGround('test');
    const window_ = await openOn('Event');
    expect(within(window_).queryByRole('button', { name: 'Assign' })).toBeNull();
    expect(within(window_).getByRole('button', { name: 'Add Details' })).toBeTruthy();
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Team meeting' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({ kind: 'EVENT', title: 'Team meeting', technicianIds: [] });
  });
});

/* ------------------------------------------------------------ on the day */

const item = (over: Partial<ScheduleDayItem> = {}): ScheduleDayItem => ({
  id: '50000000-0000-4000-8000-000000000001',
  kind: 'TASK',
  title: 'Deliver the tall ladder',
  details: 'To the north gate',
  date: '2026-12-01',
  startAt: null,
  durationMinutes: 90,
  team: [{ technicianId: BEN, name: 'Ben Sample' }],
  completed: false,
  mode: 'test',
  ...over,
});

const day = (items: ScheduleDayItem[]): JobberDayComparison => ({
  date: '2026-12-01',
  syncedAt: null,
  pushesEnabled: false,
  actionsEnabled: false,
  scheduleEdits: 'test',
  connected: true,
  technicians: [{ technicianId: ADA, name: 'Ada Lane', here: 1, inJobber: 1, done: 0, differences: 0 }],
  rows: [],
  otherWork: [],
  items,
});

describe('a task and an event on the calendar', () => {
  it('gives a task’s person a column, and puts the task in it', () => {
    const data = day([item()]);
    expect(dayColumns(data).map((column) => column.name)).toEqual(['Unassigned', 'Ada Lane', 'Ben Sample']);
    const [row] = calendarRows(data);
    expect(row).toMatchObject({ key: `item:${item().id}`, property: 'Deliver the tall ladder', technicianIds: [BEN] });
    expect(row?.jobber).toBeNull();
    expect(row?.inspectionId).toBeNull();
  });

  it('puts a task for nobody under Unassigned, and an event in every person’s column', () => {
    const data = day([item({ team: [] }), item({ id: 'e-1', kind: 'EVENT', title: 'Team meeting', team: [] }), item()]);
    const [nobody, event] = calendarRows(data);
    expect(nobody).toMatchObject({ technicianId: null, technicianIds: [] });
    expect(event?.technicianIds).toEqual([ADA, BEN]);
  });

  it('is to do until ticked, and is filed under its own entry in the Type filter', () => {
    const [open] = calendarRows(day([item()]));
    const [ticked] = calendarRows(day([item({ completed: true })]));
    expect(statusGroup(open!)).toBe('upcoming');
    expect(statusGroup(ticked!)).toBe('done');
    expect(typeKeyOf(open!)).toBe(ITEM_TYPE);
  });

  it('draws nothing for a day read before tasks existed', () => {
    const old: Partial<JobberDayComparison> = day([]);
    delete old.items;
    expect(calendarRows(old as JobberDayComparison)).toEqual([]);
  });
});

describe('a task’s popup', () => {
  const mountPopup = (shown: ScheduleDayItem) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const onClose = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <ScheduleItemPopup item={shown} onClose={onClose} />
      </QueryClientProvider>,
    );
    return onClose;
  };

  it('says what it is, who, when and how long, and that a test one is only here', () => {
    mountPopup(item());
    expect(screen.getByText('Task')).toBeTruthy();
    expect(screen.getByText('Ben Sample')).toBeTruthy();
    expect(screen.getByText('To the north gate')).toBeTruthy();
    expect(screen.getByText(/Anytime · 1.5 hours/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('saved in this app only');
    expect(durationWords(45)).toBe('45 minutes');
    expect(durationWords(60)).toBe('1 hour');
    // One with no address has no Address heading.
    expect(screen.queryByText('Address')).toBeNull();
  });

  it('says where it is, when it is somewhere', () => {
    mountPopup({ ...item(), address: '12 Sample St, Testville, TX 00000', buildingId: 'p1' });
    expect(screen.getByText('Address')).toBeTruthy();
    expect(screen.getByText('12 Sample St, Testville, TX 00000')).toBeTruthy();
  });

  it('ticks it done with one request', async () => {
    mountPopup(item());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Completed' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ path: `${JOBBER}/day/items/${item().id}/complete`, method: 'POST', body: { completed: true } });
  });

  it('deletes only after a confirmation that names it', async () => {
    const onClose = mountPopup(item());
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Delete this task?' });
    expect(confirm.textContent).toContain('Deliver the tall ladder');
    expect(writes()).toEqual([]);
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ path: `${JOBBER}/day/items/${item().id}`, method: 'DELETE' });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('has no Completed for an event', () => {
    mountPopup(item({ kind: 'EVENT', team: [] }));
    expect(screen.getByText('Event')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Completed' })).toBeNull();
    // Nor photographs, nor a clock: nobody does an event.
    expect(screen.queryByText('Photos')).toBeNull();
    expect(screen.queryByText('Time')).toBeNull();
  });

  // A photograph before Completed, and the task's time (the office, 2026-12-08). Invented names and times.
  const PHOTO = { id: '70000000-0000-4000-8000-000000000001', takenAt: '2026-12-01T15:40:00.000Z', takenBy: 'Ben Sample' };

  it('cannot be ticked done until it has a photo, says why, and sends nothing', () => {
    mountPopup(item({ photoRequired: true, photos: [] }));
    const tick = screen.getByRole('checkbox', { name: 'Completed' });
    expect(tick.hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('needs-photo').textContent).toContain('It needs a photo first');
    expect(screen.getByText('None yet.')).toBeTruthy();
    fireEvent.click(tick);
    expect(calls.made).toEqual([]);
  });

  it('shows its photographs, each read once from this app, and can then be ticked done', async () => {
    mountPopup(item({ photoRequired: true, photos: [PHOTO] }));
    const photo = await screen.findByRole('img', { name: 'Photo 1, by Ben Sample, 9:40 AM' });
    expect(photo.getAttribute('src')).toBe('blob:task-photo');
    expect(calls.made).toEqual([{ path: `${JOBBER}/day/items/${item().id}/photos/${PHOTO.id}/content`, method: 'GET', body: undefined }]);
    expect(screen.queryByTestId('needs-photo')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Completed' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ path: `${JOBBER}/day/items/${item().id}/complete`, body: { completed: true } });
  });

  it('says so when a photograph cannot be shown, and whose it was when they have left', async () => {
    const original = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => {
      throw new Error('no room');
    });
    try {
      mountPopup(item({ photoRequired: true, photos: [{ ...PHOTO, takenBy: null, takenAt: '2026-12-02T15:40:00.000Z' }] }));
      // Taken the day after the one the task is on: the day is said. Nobody is named.
      const tile = await screen.findByRole('img', { name: /^Photo 1, .*9:40 AM: it could not be shown$/ });
      expect(tile.getAttribute('aria-label')).not.toContain('by ');
      expect(tile.textContent).toBe('Unavailable');
    } finally {
      URL.createObjectURL = original;
    }
  });

  it('can be unticked once it is completed, whatever photographs it has', async () => {
    mountPopup(item({ photoRequired: true, photos: [], completed: true }));
    const tick = screen.getByRole('checkbox', { name: 'Completed' });
    expect(tick.hasAttribute('disabled')).toBe(false);
    fireEvent.click(tick);
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body).toEqual({ completed: false });
  });

  it('shows its time only when the office asked for it to be tracked', () => {
    mountPopup(
      item({
        trackTime: true,
        startedAt: '2026-12-01T15:14:00.000Z',
        completedAt: '2026-12-01T16:02:00.000Z',
        completed: true,
        photoRequired: true,
        photos: [PHOTO],
      }),
    );
    expect(screen.getByText('Time')).toBeTruthy();
    expect(screen.getByText('9:14 AM to 10:02 AM · 48 min')).toBeTruthy();
  });

  it('has no Time for a task whose time is not tracked', () => {
    mountPopup(item({ photoRequired: true, photos: [] }));
    expect(screen.queryByText('Time')).toBeNull();
    expect(screen.getByText('Photos')).toBeTruthy();
  });

  it('shows neither photographs nor a clock for one of Jobber’s tasks: they are not kept here', () => {
    mountPopup(jobberTask({ photoRequired: true, trackTime: true, photos: [PHOTO] }));
    expect(screen.queryByText('Photos')).toBeNull();
    expect(screen.queryByText('Time')).toBeNull();
    expect(calls.made).toEqual([]);
  });

  it('words the clock as it stands, and makes up no length', () => {
    const at = { date: '2026-12-01', startedAt: null, completedAt: null, completed: false };
    const started = '2026-12-01T15:14:00.000Z';
    expect(trackedTimeWords(at)).toBe('Not started');
    expect(trackedTimeWords({ ...at, startedAt: started })).toBe('Started 9:14 AM');
    expect(trackedTimeWords({ ...at, startedAt: started, completedAt: '2026-12-01T16:26:00.000Z', completed: true })).toBe(
      '9:14 AM to 10:26 AM · 1 hr 12 min',
    );
    expect(trackedTimeWords({ ...at, startedAt: started, completedAt: '2026-12-01T15:14:20.000Z', completed: true })).toBe(
      '9:14 AM to 9:14 AM · under a minute',
    );
    // The office ticked it and nobody had started it.
    expect(trackedTimeWords({ ...at, completedAt: '2026-12-01T16:02:00.000Z', completed: true })).toContain('no time was kept');
    // Unticked again: its start is kept, and it is running.
    expect(trackedTimeWords({ ...at, startedAt: started, completedAt: null })).toBe('Started 9:14 AM');
    // Started the day after the one it is on: the day is said.
    const late = trackedTimeWords({ ...at, startedAt: '2026-12-02T15:14:00.000Z' });
    expect(late).toMatch(/^Started .+, 9:14 AM$/);
    expect(late).toContain('2');
  });

  // Jobber's own task (2026-12-08: "can we also get the key information?"). Invented addresses and codes.
  const jobberTask = (over: Partial<ScheduleDayItem> = {}) =>
    item({
      id: 'jobber-task:task-keys',
      title: 'Key information',
      details: '1 Example St (Key #2) 2 Sample Ave (Key #1 and LB Code: 0000)',
      durationMinutes: 1440,
      team: [{ technicianId: BEN, name: 'Ben Sample' }],
      address: '100 Example Fwy, Ste 1, Houston, Texas 77000',
      mode: 'live',
      source: 'jobber',
      jobberTeam: ['Ben Sample', 'Sam Outside'],
      client: 'EXAMPLE OFFICE',
      ...over,
    });

  it("shows one of Jobber's tasks as Jobber has it: its client, its details, everyone on it, and where", () => {
    mountPopup(jobberTask());
    expect(screen.getByText('Key information')).toBeTruthy();
    expect(screen.getByText('Task in Jobber')).toBeTruthy();
    expect(screen.getByText('EXAMPLE OFFICE')).toBeTruthy();
    expect(screen.getByText('1 Example St (Key #2) 2 Sample Ave (Key #1 and LB Code: 0000)')).toBeTruthy();
    expect(screen.getByText('Ben Sample')).toBeTruthy();
    // Somebody Jobber has on it who is not a technician here is still named.
    expect(screen.getByText('Sam Outside')).toBeTruthy();
    expect(screen.getByText('100 Example Fwy, Ste 1, Houston, Texas 77000')).toBeTruthy();
    expect(screen.getByText('Anytime')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Completed' }).getAttribute('aria-checked')).toBe('false');
  });

  // The office, 2026-12-21, with Jobber's own popup and its Completed tick: "add complete task on inspection app under task".
  it("ticks one of Jobber's tasks Completed with one request, naming it by Jobber's id, and asks nothing on opening", async () => {
    mountPopup(jobberTask());
    expect(calls.made).toEqual([]);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Completed' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      path: '/api/v1/admin/integrations/jobber/day/tasks/complete',
      method: 'POST',
      body: { jobberTaskId: 'task-keys', completed: true },
    });
  });

  it("unticks one Jobber has as completed, and cannot delete it", async () => {
    mountPopup(jobberTask({ completed: true }));
    expect(screen.getByRole('checkbox', { name: 'Completed' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.getByRole('note').textContent).toContain('Completed is sent to Jobber');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Completed' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body).toEqual({ jobberTaskId: 'task-keys', completed: false });
  });

  it("says what Jobber said when it does not take the tick", async () => {
    server.refuse = 'Jobber did not take it: the task is locked.';
    mountPopup(jobberTask());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Completed' }));
    expect((await screen.findByRole('alert')).textContent).toContain('the task is locked');
  });

  it("puts one of Jobber's tasks in the column of the technician it is for", () => {
    const rows = calendarRows(day([jobberTask()]));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: 'item:jobber-task:task-keys', technicianIds: [BEN], property: 'Key information' });
  });
});

describe("a work order's job, named as the office names one in Jobber", () => {
  it('is the street, the zone, the category and the number', () => {
    expect(workOrderJobberTitle({ address: '12 Sample St, Testville, TX 00000', zone: 'Zone 04', category: ' General Maintenance ', number: 44833 })).toBe(
      '12 Sample St - Zone 4 - General Maintenance - #44833',
    );
  });

  it('leaves out what the work order does not carry', () => {
    expect(workOrderJobberTitle({ address: '12 Sample St', zone: null, category: null, number: 7 })).toBe('12 Sample St - #7');
    expect(workOrderJobberTitle({ address: null, zone: null, category: null, number: null })).toBe('');
  });

  it('writes the instructions as the problem, then who to ask for and their number', () => {
    expect(
      workOrderJobberInstructions({
        description: ' No heat ',
        tenants: [
          { name: null, phone: null },
          { name: 'Sample Tenant', phone: '5550100' },
        ],
      }),
    ).toBe('No heat - Sample Tenant - 5550100');
    expect(workOrderJobberInstructions({ description: 'No heat', tenants: [] })).toBe('No heat');
    expect(workOrderJobberInstructions({ description: null, tenants: [] })).toBe('');
  });

  it('puts the gate, the lockbox and the key information under it, in that order, a line each', () => {
    expect(
      workOrderJobberInstructions({
        description: 'No heat',
        tenants: [{ name: 'Sample Tenant', phone: '5550100' }],
        access: [
          { label: 'Key Information', value: ' Under the mat ' },
          { label: 'Lockbox Code', value: '0000' },
          { label: 'Gate Code', value: '#1111' },
          { label: 'Lockbox Code', value: '  ' },
        ],
      }),
    ).toBe('No heat - Sample Tenant - 5550100\nGate Code: #1111\nLockbox Code: 0000\nKey Information: Under the mat');
    // With nothing else to say, they are still said.
    expect(workOrderJobberInstructions({ description: null, tenants: [], access: [{ label: 'Gate Code', value: '#1111' }] })).toBe('Gate Code: #1111');
  });
});
