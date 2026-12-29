import type { JobberDayRow } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CalendarVisit } from './calendar-visit';

/**
 * The popup of a visit only this app has (the office, 2026-12-21: "i want all
 * pop up to be the same we cant rely on jobber since we are trying to remove
 * it, the reason we are syncing because they are still using jobber now").
 * It is the popup a Jobber visit has, and what it changes is saved in this
 * app, through the requests the visit's own page already makes. Everything
 * here is invented.
 */

const sent = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method: string | undefined; body: unknown }>, reads: [] as string[] }));
/** The visit's checklists and line items as the server holds them, and Jobber's price list. */
const kept = vi.hoisted(() => ({ extras: { checklists: [] as Array<{ id: string; name: string; questions: number }>, lineItems: [] as unknown[] } }));
/** IT tools > Switches, as the server has them. */
const switches = vi.hoisted(() => ({ appVisitScheduleLater: false }));
/** Whether the visit is scheduled later, as the server holds it. */
const setAside = vi.hoisted(() => ({ later: false }));
/** The visit's team reminder as the server holds it. */
const reminder = vi.hoisted(() => ({ minutesBefore: null as number | null }));
vi.mock('@/lib/api', () => ({
  queryString: () => '',
  api: async (path: string, init: { method?: string; body?: string } = {}) => {
    if (!init.method && path.endsWith('/on-file'))
      return {
        tenants: [{ name: 'Pat Example', phones: ['(713) 555-0100'], email: 'pat@example.com', source: 'WORK_ORDER' }],
        access: [
          { label: 'Gate Code', value: '4321' },
          { label: 'Lockbox Code', value: '77' },
        ],
      };
    if (!init.method && path.endsWith('/visit-extras')) return kept.extras;
    if (!init.method && path.endsWith('/schedule-later')) return { later: setAside.later };
    if (!init.method && path.endsWith('/visit-reminder')) return { minutesBefore: reminder.minutesBefore, sentFor: null };
    if (!init.method && path.endsWith('/admin/checklists'))
      return [
        { id: 'c-hvac', name: 'HVAC Inspection', autoAttachJobs: false, items: [{ kind: 'NUMBER', label: 'Filter size', options: [], required: false }], updatedAt: '2026-12-22T15:00:00.000Z' },
        { id: 'c-maint', name: 'Maintenance', autoAttachJobs: true, items: [], updatedAt: '2026-12-22T15:00:00.000Z' },
      ];
    if (!init.method && path.endsWith('/day/line-items'))
      return {
        items: [{ id: 'p-1', name: 'Filter Change', description: 'One filter, changed', unitPrice: 39.99, category: 'SERVICE' }],
        canSend: true,
        reason: null,
      };
    if (!init.method && path.endsWith('/it-switches')) return { ...switches };
    if (!init.method && path.endsWith('/admin/inspections/visit-1')) {
      sent.reads.push(path);
      return { id: 'visit-1', officeNotes: [{ text: 'Owner called.' }, { text: 'Gate sticks.' }] };
    }
    // The day as the calendar reads it: who is on the Schedule, and (here) nothing else on it.
    if (!init.method) return { rows: [], technicians: [], team: [{ technicianId: 't-ada', name: 'Ada Lane' }, { technicianId: 't-zoe', name: 'Zoe Park' }] };
    sent.calls.push({ path, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    return {};
  },
}));
// Whether the timesheet may be read for the on-site line (2026-12-29): it may.
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: () => true }) }));
vi.mock('sonner', () => ({ toast: { success: () => undefined, error: () => undefined } }));
// The job page's own notes component, which has its own tests: here, only that the window hands it the job.
vi.mock('@/components/job-notes', () => ({
  OfficeNotes: ({ inspection }: { inspection: { id: string; officeNotes: { text: string }[] } }) => (
    <div>
      office notes of {inspection.id}: {inspection.officeNotes.map((note) => note.text).join(' / ')}
    </div>
  ),
  TechnicianNotes: ({ inspection }: { inspection: { id: string } }) => <div>technician notes of {inspection.id}</div>,
}));

const row = (over: Partial<JobberDayRow> = {}): JobberDayRow => ({
  key: 'visit-1',
  inspectionId: 'visit-1',
  jobberVisitId: null,
  property: '12 Sample St',
  buildingId: 'b-1',
  inspectionType: 'MAINTENANCE',
  status: 'SCHEDULED',
  technicianId: 't-ada',
  here: { startAt: null, technician: 'Ada Lane', details: 'Water is not getting hot', address: '12 Sample St, Houston, TX 77002' },
  jobber: null,
  state: 'NOT_IN_JOBBER',
  differences: ['Not booked in Jobber'],
  waitingToSend: false,
  importNote: null,
  ...over,
});

const open = (visit: JobberDayRow, tile: RegExp = /12 Sample St/) => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CalendarVisit date="2026-12-21" row={visit} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: tile }));
  return screen.getByRole('dialog');
};

beforeEach(() => {
  sent.calls = [];
  sent.reads = [];
  switches.appVisitScheduleLater = false;
  setAside.later = false;
  kept.extras = { checklists: [], lineItems: [] };
});

describe('the popup of a visit only this app has', () => {
  it('shows what this app knows of it: the notes under Details, and the whole address as its Location', () => {
    const popup = open(row());
    expect(within(popup).getByText('Water is not getting hot')).toBeInTheDocument();
    expect(within(popup).getByRole('heading', { name: 'Location' })).toBeInTheDocument();
    expect(within(popup).getByText('12 Sample St, Houston, TX 77002')).toBeInTheDocument();
    expect(within(popup).getByText('Ada Lane')).toBeInTheDocument();
    // Opening it changes nothing.
    expect(sent.calls).toEqual([]);
  });

  // The office, 2026-12-22, of the property's name being the only link in a job's popup, which opens the
  // property: "it should be job details right? ... we already know the difference between inspection or a work order".
  it('links a repair job with no job number to its job page, beside the property', async () => {
    const popup = open(row());
    expect(within(popup).getByRole('link', { name: '12 Sample St' })).toHaveAttribute('href', '/properties/b-1');
    expect(within(popup).getByRole('link', { name: 'Job details' })).toHaveAttribute('href', '/inspections/visit-1');
    expect(within(popup).queryByRole('link', { name: 'Inspection details' })).toBeNull();
  });

  it('links an inspection with no job number to the inspection', () => {
    const popup = open(row({ inspectionType: 'HVAC' }));
    expect(within(popup).getByRole('link', { name: 'Inspection details' })).toHaveAttribute('href', '/inspections/visit-1');
    expect(within(popup).queryByRole('link', { name: 'Job details' })).toBeNull();
  });

  it('keeps the job number as the link when the visit is in a job', () => {
    const popup = open(row({ job: { id: 'job-9', number: '9', title: 'Repair', kinds: ['MAINTENANCE'] } }));
    expect(within(popup).getByRole('link', { name: 'Job #9' })).toHaveAttribute('href', '/jobs/job-9');
    expect(within(popup).queryByRole('link', { name: 'Job details' })).toBeNull();
  });

  it('puts another technician on it from the +, as a reassignment saved here', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Add a technician' }));
    fireEvent.click(await screen.findByRole('button', { name: /Zoe Park/ }));

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toMatchObject({
      path: '/api/v1/admin/inspections/visit-1/reassign',
      method: 'POST',
      body: { technicianId: 't-zoe', reason: 'Changed on the Schedule' },
    });
  });

  it('assigns, not reassigns, a visit nobody is on', async () => {
    const popup = open(row({ technicianId: null, here: { startAt: null, technician: null } }));
    expect(within(popup).getByText('Unassigned')).toBeInTheDocument();
    fireEvent.click(within(popup).getByRole('button', { name: 'Add a technician' }));
    fireEvent.click(await screen.findByRole('button', { name: /Ada Lane/ }));

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toMatchObject({ path: '/api/v1/admin/inspections/visit-1/assign', body: { technicianId: 't-ada' } });
  });

  it('takes the technician off with the ×', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Remove Ada Lane' }));

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toMatchObject({
      path: '/api/v1/admin/inspections/visit-1/unassign',
      body: { reason: 'Removed on the Schedule' },
    });
  });

  it('asks before Completed closes the visit, and sends nothing when that is cancelled', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('checkbox', { name: 'Completed' }));
    const asking = await screen.findByRole('alertdialog');
    expect(within(asking).getByText(/without the review/)).toBeInTheDocument();
    fireEvent.click(within(asking).getByRole('button', { name: 'Cancel' }));
    expect(sent.calls).toEqual([]);

    fireEvent.click(within(popup).getByRole('checkbox', { name: 'Completed' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Mark completed' }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toMatchObject({
      path: '/api/v1/admin/inspections/visit-1/complete',
      body: { reason: 'Marked completed on the Schedule' },
    });
  });

  it('opens a completed visit again when Completed is unticked', async () => {
    const popup = open(row({ status: 'COMPLETED' }));
    const box = within(popup).getByRole('checkbox', { name: 'Completed' });
    expect(box).toBeChecked();
    fireEvent.click(box);

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toMatchObject({ path: '/api/v1/admin/inspections/visit-1/reopen', method: 'POST' });
  });

  it('saves new instructions from Edit, and only what was changed', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
    const window = await screen.findByRole('dialog', { name: 'Edit visit' });
    expect(within(window).getByLabelText('Start date')).toHaveTextContent('Dec 21, 2026');
    // Empty until the office writes them: the Details are not the instructions (2026-12-21).
    expect(within(window).getByLabelText('Instructions')).toHaveValue('');
    fireEvent.change(within(window).getByLabelText('Instructions'), { target: { value: 'Call the tenant before going' } });
    fireEvent.click(within(window).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toEqual({
      path: '/api/v1/admin/inspections/visit-1/jobber-visit',
      method: 'PATCH',
      body: { details: 'Call the tenant before going' },
    });
  });

  // The office, 2026-12-22, of what Edit visit lacked beside Jobber's: the title could not be typed.
  it('gives the visit a title of its own from Edit, sent with its instructions, and calls it that on the Schedule', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
    const window = await screen.findByRole('dialog', { name: 'Edit visit' });
    // Until it has one it goes by its property.
    expect(within(window).getByLabelText('Title')).toHaveValue('12 Sample St');
    fireEvent.change(within(window).getByLabelText('Title'), { target: { value: '  Water heater - second look ' } });
    fireEvent.click(within(window).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toEqual({
      path: '/api/v1/admin/inspections/visit-1/jobber-visit',
      method: 'PATCH',
      body: { details: '', title: 'Water heater - second look' },
    });
  });

  it('shows the title the visit was given, over its property, and keeps it when the box is emptied', async () => {
    // The calendar calls it by that title too, so that is what is clicked.
    const popup = open(row({ here: { startAt: null, technician: 'Ada Lane', title: 'Water heater - second look' } }), /Water heater - second look/);
    expect(within(popup).getByText('Water heater - second look')).toBeInTheDocument();
    fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
    const window = await screen.findByRole('dialog', { name: 'Edit visit' });
    expect(within(window).getByLabelText('Title')).toHaveValue('Water heater - second look');
    fireEvent.change(within(window).getByLabelText('Title'), { target: { value: '' } });
    fireEvent.click(within(window).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit visit' })).not.toBeInTheDocument());
    expect(sent.calls).toEqual([]);
  });

  it('sends nothing from Edit when nothing was changed', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Edit visit' })).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit visit' })).toBeNull());
    expect(sent.calls).toEqual([]);
  });

  // The office, 2026-12-21: "we are cloning the jobber!!!!!!" -- Edit visit was a day and a box of notes.
  it("lays Edit visit out as Jobber's: title, instructions, job details, schedule, team, and Delete, Cancel, Save", async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
    const window = await screen.findByRole('dialog', { name: 'Edit visit' });
    expect(within(window).getByLabelText('Title')).toHaveValue('12 Sample St');
    for (const heading of ['Job details', 'Schedule', 'Team', 'Checklists', 'Line items'])
      expect(within(window).getByRole('heading', { name: heading })).toBeInTheDocument();
    for (const label of ['Start date', 'End date', 'Start time', 'End time'])
      expect(within(window).getByLabelText(label)).toBeInTheDocument();
    // With no hours it is Anytime, and the times are greyed as Jobber's are.
    expect(within(window).getByRole('checkbox', { name: 'Anytime' })).toBeChecked();
    expect(within(window).getByLabelText('Start time')).toBeDisabled();
    for (const button of ['Delete', 'Cancel', 'Save']) expect(within(window).getByRole('button', { name: button })).toBeInTheDocument();
  });

  it('saves hours as Texas clock times, and Anytime clears them', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
    const window = await screen.findByRole('dialog', { name: 'Edit visit' });
    fireEvent.click(within(window).getByRole('checkbox', { name: 'Anytime' }));
    fireEvent.change(within(window).getByLabelText('Start time'), { target: { value: '13:00' } });
    fireEvent.change(within(window).getByLabelText('End time'), { target: { value: '14:30' } });
    fireEvent.click(within(window).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toEqual({
      path: '/api/v1/admin/inspections/visit-1',
      method: 'PATCH',
      body: { startTime: '13:00', endTime: '14:30' },
    });
  });

  it('opens with the hours the visit has, and sends Anytime when they are taken off', async () => {
    // 9:00 to 10:30 a.m. in Texas (CST).
    const popup = open(row({ here: { startAt: '2026-12-21T15:00:00.000Z', endAt: '2026-12-21T16:30:00.000Z', technician: 'Ada Lane' } }));
    fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
    const window = await screen.findByRole('dialog', { name: 'Edit visit' });
    expect(within(window).getByLabelText('Start time')).toHaveValue('09:00');
    expect(within(window).getByLabelText('End time')).toHaveValue('10:30');
    fireEvent.click(within(window).getByRole('checkbox', { name: 'Anytime' }));
    fireEvent.click(within(window).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]!.body).toEqual({ anytime: true });
  });

  it('refuses an end time that is not after the start, and sends nothing', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
    const window = await screen.findByRole('dialog', { name: 'Edit visit' });
    fireEvent.click(within(window).getByRole('checkbox', { name: 'Anytime' }));
    fireEvent.change(within(window).getByLabelText('End time'), { target: { value: '08:00' } });
    fireEvent.click(within(window).getByRole('button', { name: 'Save' }));

    expect(await within(window).findByRole('alert')).toHaveTextContent('The end time has to be after the start time.');
    expect(sent.calls).toEqual([]);
  });

  it('takes the technician off from Edit only when Save is pressed', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
    const window = await screen.findByRole('dialog', { name: 'Edit visit' });
    fireEvent.click(within(window).getByRole('button', { name: 'Remove Ada Lane' }));
    expect(sent.calls).toEqual([]);
    fireEvent.click(within(window).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toMatchObject({ path: '/api/v1/admin/inspections/visit-1/unassign', method: 'POST' });
  });

  it('asks before Delete, and cancels the visit here', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
    const window = await screen.findByRole('dialog', { name: 'Edit visit' });
    fireEvent.click(within(window).getByRole('button', { name: 'Delete' }));
    expect(sent.calls).toEqual([]);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the visit' }));

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toEqual({
      path: '/api/v1/admin/inspections/visit-1',
      method: 'PATCH',
      body: { status: 'CANCELLED', cancellationReason: 'Deleted on the Schedule' },
    });
  });

  // The office, 2026-12-21, shown Details going to the inspection's page: "it should be like this", of Jobber's Visit details.
  it("opens Visit details from Details, laid out as Jobber's, and leaves the Schedule where it is", async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Details' }));
    const window = await screen.findByRole('dialog', { name: 'Visit details' });
    expect(within(window).getByText('12 Sample St, Houston, TX 77002')).toBeInTheDocument();
    expect(within(window).getByText(/Anytime/)).toBeInTheDocument();
    expect(within(window).getByRole('link', { name: 'Directions' })).toHaveAttribute('href', expect.stringContaining('google.com/maps/dir'));
    expect(within(window).getByRole('button', { name: 'Mark Complete' })).toBeEnabled();
    expect(within(window).getByRole('button', { name: /More Actions/ })).toBeInTheDocument();
    for (const tab of ['Info', 'Client', 'Notes', 'Checklists']) expect(within(window).getByRole('tab', { name: tab })).toBeInTheDocument();
    expect(within(window).getByText('Water is not getting hot')).toBeInTheDocument();
    expect(within(window).getByText('Ada Lane')).toBeInTheDocument();
    expect(sent.calls).toEqual([]);
  });

  it('asks before Mark Complete in Visit details closes the visit', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Details' }));
    const window = await screen.findByRole('dialog', { name: 'Visit details' });
    fireEvent.click(within(window).getByRole('button', { name: 'Mark Complete' }));
    expect(sent.calls).toEqual([]);
    fireEvent.click(await screen.findByRole('button', { name: 'Mark completed' }));

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toMatchObject({ path: '/api/v1/admin/inspections/visit-1/complete', method: 'POST' });
  });

  // The office, 2026-12-21: "for details - this is the description form the maintenance db ... the tenant
  // ccontact gate, lock codes put em in details", and "for instruction leave it empty".
  it('puts the tenant’s contact and the gate and lockbox codes under Details, in the popup and in both windows', async () => {
    const popup = open(row());
    const onFile = await within(popup).findByLabelText('On file');
    expect(onFile).toHaveTextContent('Tenant:Pat Example · (713) 555-0100 · pat@example.com');
    expect(onFile).toHaveTextContent('Gate Code:4321');
    expect(onFile).toHaveTextContent('Lockbox Code:77');

    fireEvent.click(within(popup).getByRole('button', { name: 'Details' }));
    const details = await screen.findByRole('dialog', { name: 'Visit details' });
    expect(within(details).getByRole('heading', { name: 'Details' })).toBeInTheDocument();
    expect(within(details).getByText('Water is not getting hot')).toBeInTheDocument();
    expect(await within(details).findByLabelText('On file')).toHaveTextContent('Gate Code:4321');
    // Its instructions are their own, and nobody has written any.
    expect(within(details).getByText('No instructions')).toBeInTheDocument();
  });

  it('shows the instructions the office wrote, apart from the Details', async () => {
    const popup = open(row({ here: { startAt: null, technician: 'Ada Lane', details: 'Water is not getting hot', instructions: 'Park on the street' } }));
    fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
    const window = await screen.findByRole('dialog', { name: 'Edit visit' });
    expect(within(window).getByLabelText('Instructions')).toHaveValue('Park on the street');
    expect(within(within(window).getByRole('region', { name: 'Details' })).getByText('Water is not getting hot')).toBeInTheDocument();
  });

  // The office, 2026-12-22, of the box drawn and not tickable: "why schedule later is not working?", then
  // "can we have toggle button on for switching on ... put it in it tools".
  describe('Schedule later in Edit', () => {
    const edit = async (visit = row()) => {
      const popup = open(visit);
      fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
      return screen.findByRole('dialog', { name: 'Edit visit' });
    };
    const later = (window_: HTMLElement) => within(window_).getByRole('checkbox', { name: /Schedule later/ });

    it('cannot be ticked while its switch in IT tools is off', async () => {
      const window = await edit();
      expect(later(window)).toBeDisabled();
      expect(within(window).getByText(/A visit here has to be on a day/)).toBeInTheDocument();
    });

    // The office, 2026-12-22, with Jobber's Edit visit beside this one: "when i click unscheduled later, it
    // should not take off the assign technician".
    it('with the switch on, marks the visit for later when Save is pressed, and leaves whoever is on it on it', async () => {
      switches.appVisitScheduleLater = true;
      const window = await edit();
      await waitFor(() => expect(later(window)).toBeEnabled());
      fireEvent.click(later(window));
      expect(within(window).getByText(/Off the calendar and in Unscheduled, with Ada Lane still on it/)).toBeInTheDocument();
      // No day and no hours are its to give once it is for later; the team is as it was.
      expect(within(window).getByLabelText('Start date')).toBeDisabled();
      expect(within(window).getByLabelText('Start time')).toBeDisabled();
      expect(within(window).getByRole('checkbox', { name: 'Anytime' })).toBeDisabled();
      expect(within(window).getByRole('button', { name: 'Remove Ada Lane' })).toBeInTheDocument();
      expect(sent.calls).toEqual([]);
      fireEvent.click(within(window).getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(sent.calls).toHaveLength(1));
      expect(sent.calls).toEqual([{ path: '/api/v1/admin/inspections/visit-1/schedule-later', method: 'PUT', body: { later: true } }]);
    });

    it('with the switch on, sends nothing when the tick is taken back', async () => {
      switches.appVisitScheduleLater = true;
      const window = await edit();
      await waitFor(() => expect(later(window)).toBeEnabled());
      fireEvent.click(later(window));
      fireEvent.click(later(window));
      fireEvent.click(within(window).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit visit' })).not.toBeInTheDocument());
      expect(sent.calls).toEqual([]);
    });

    it('with the switch on, can be ticked on a visit nobody is on, as Jobber’s can', async () => {
      switches.appVisitScheduleLater = true;
      const window = await edit(row({ technicianId: null, here: { startAt: null, technician: null } }));
      await waitFor(() => expect(later(window)).toBeEnabled());
      fireEvent.click(later(window));
      fireEvent.click(within(window).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(sent.calls).toHaveLength(1));
      expect(sent.calls[0]).toMatchObject({ path: '/api/v1/admin/inspections/visit-1/schedule-later', body: { later: true } });
    });

    // Jobber's own, seen on its test visit 2026-12-22: unticked, the visit is offered today, from the next hour on.
    it('opens ticked on a visit already scheduled later, and unticked puts it on today at the next hour, as Jobber does', async () => {
      switches.appVisitScheduleLater = true;
      setAside.later = true;
      const window = await edit();
      await waitFor(() => expect(later(window)).toBeChecked());
      fireEvent.click(later(window));
      const start = (within(window).getByLabelText('Start time') as HTMLInputElement).value;
      const end = (within(window).getByLabelText('End time') as HTMLInputElement).value;
      expect(start).toMatch(/^[0-9]{2}:00$/);
      expect(within(window).getByRole('checkbox', { name: 'Anytime' })).not.toBeChecked();
      fireEvent.click(within(window).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(sent.calls).toHaveLength(2));
      // Its new day and hours first, then the mark off, which is what puts it back on the calendar.
      expect(sent.calls[0]).toMatchObject({ path: '/api/v1/admin/inspections/visit-1', method: 'PATCH', body: { startTime: start, endTime: end } });
      expect((sent.calls[0].body as { scheduledAt?: string }).scheduledAt).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
      expect(sent.calls[1]).toMatchObject({ path: '/api/v1/admin/inspections/visit-1/schedule-later', body: { later: false } });
    });
  });

  // The office, 2026-12-22, of the two things Edit visit still drew unlike Jobber's: "okay do it".
  describe('the team field and the team reminder in Edit', () => {
    const edit = async (visit = row()) => {
      const popup = open(visit);
      fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
      const window_ = await screen.findByRole('dialog', { name: 'Edit visit' });
      await waitFor(() => expect(within(window_).getByRole('combobox', { name: 'Team reminder' })).toBeEnabled());
      return window_;
    };
    const choose = (window_: HTMLElement, value: string) =>
      fireEvent.change(window_.querySelector('select[aria-hidden="true"]') as HTMLSelectElement, { target: { value } });
    const saved = () => sent.calls.filter((call) => call.path.endsWith('/visit-reminder'));
    afterEach(() => {
      reminder.minutesBefore = null;
    });

    it('opens on Jobber’s "No reminder set", and sends nothing of it when it was not touched', async () => {
      const window_ = await edit();
      expect(within(window_).getByRole('combobox', { name: 'Team reminder' })).toHaveTextContent('No reminder set');
      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit visit' })).not.toBeInTheDocument());
      expect(sent.calls).toEqual([]);
    });

    it('saves the time chosen, in minutes before the start', async () => {
      const window_ = await edit();
      choose(window_, '30');
      expect(within(window_).getByRole('combobox', { name: 'Team reminder' })).toHaveTextContent('30 minutes before');
      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(saved()).toHaveLength(1));
      expect(saved()[0]).toEqual({ path: '/api/v1/admin/inspections/visit-1/visit-reminder', method: 'PUT', body: { minutesBefore: 30 } });
    });

    it('opens on the one the visit has, and takes it off with "No reminder set"', async () => {
      reminder.minutesBefore = 60;
      const window_ = await edit();
      await waitFor(() => expect(within(window_).getByRole('combobox', { name: 'Team reminder' })).toHaveTextContent('1 hour before'));
      choose(window_, 'none');
      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(saved()).toHaveLength(1));
      expect(saved()[0].body).toEqual({ minutesBefore: null });
    });

    it('shows whoever is on the visit inside the team field, where the list opens from', async () => {
      const window_ = await edit();
      const opener = within(window_).getByRole('button', { name: 'Assign team members' });
      fireEvent.click(opener);
      fireEvent.click(await screen.findByRole('button', { name: /Zoe Park/ }));
      expect(opener.parentElement).toHaveTextContent('Zoe Park');
      expect(within(window_).getByRole('button', { name: 'Remove Zoe Park' })).toBeInTheDocument();
    });
  });

  // The office, 2026-12-22, with Jobber's Edit visit beside ours: "can we also add checklists and line items?
  // this one is for in app test only".
  describe('checklists and line items in Edit', () => {
    const edit = async () => {
      const popup = open(row());
      fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
      const window_ = await screen.findByRole('dialog', { name: 'Edit visit' });
      await waitFor(() => expect(within(window_).getByRole('button', { name: /Add Line Item/ })).toBeEnabled());
      return window_;
    };
    const saved = () => sent.calls.filter((call) => call.path.endsWith('/visit-extras'));

    it('sends nothing of them when neither was touched', async () => {
      const window_ = await edit();
      expect(within(window_).getByText('No line items')).toBeInTheDocument();
      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit visit' })).not.toBeInTheDocument());
      expect(sent.calls).toEqual([]);
    });

    it('fills a line from Jobber’s price list by its name, totals it, and saves it in cents', async () => {
      const window_ = await edit();
      fireEvent.click(within(window_).getByRole('button', { name: /Add Line Item/ }));
      await waitFor(() => expect(window_.querySelector('datalist option[value="Filter Change"]')).not.toBeNull());
      fireEvent.change(within(window_).getByLabelText('Line 1 name'), { target: { value: 'Filter Change' } });
      expect(within(window_).getByLabelText('Line 1 description')).toHaveValue('One filter, changed');
      expect(within(window_).getByLabelText('Line 1 unit price')).toHaveValue(39.99);
      fireEvent.change(within(window_).getByLabelText('Line 1 quantity'), { target: { value: '2' } });
      expect(within(window_).getByLabelText('Line 1 total')).toHaveTextContent('$79.98');
      expect(within(window_).getByText('Total $79.98')).toBeInTheDocument();
      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(saved()).toHaveLength(1));
      expect(saved()[0]).toEqual({
        path: '/api/v1/admin/inspections/visit-1/visit-extras',
        method: 'PUT',
        body: { checklistIds: [], lineItems: [{ name: 'Filter Change', description: 'One filter, changed', quantity: 2, unitPriceCents: 3999 }] },
      });
    });

    it('takes a line of the office’s own, and refuses one with a price and no name', async () => {
      const window_ = await edit();
      fireEvent.click(within(window_).getByRole('button', { name: /Add Line Item/ }));
      fireEvent.change(within(window_).getByLabelText('Line 1 unit price'), { target: { value: '15' } });
      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
      expect(await within(window_).findByRole('alert')).toHaveTextContent('Give each line item a name, or remove it.');
      expect(sent.calls).toEqual([]);

      fireEvent.change(within(window_).getByLabelText('Line 1 name'), { target: { value: 'Trip charge' } });
      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(saved()).toHaveLength(1));
      expect(saved()[0]!.body).toEqual({ checklistIds: [], lineItems: [{ name: 'Trip charge', description: '', quantity: 1, unitPriceCents: 1500 }] });
    });

    it('shows what the visit already has, and removes a line and a checklist', async () => {
      kept.extras = {
        checklists: [{ id: 'c-maint', name: 'Maintenance', questions: 0 }],
        lineItems: [
          { name: 'Filter Change', description: '', quantity: 1, unitPriceCents: 3999 },
          { name: 'Trip charge', description: '', quantity: 1, unitPriceCents: 1500 },
        ],
      };
      const window_ = await edit();
      const attached = within(window_).getByRole('list', { name: 'Checklists on this visit' });
      expect(within(attached).getByText('Maintenance')).toBeInTheDocument();
      expect(within(window_).getByLabelText('Line 2 name')).toHaveValue('Trip charge');
      fireEvent.click(within(window_).getByRole('button', { name: 'Remove line 1' }));
      fireEvent.click(within(window_).getByRole('button', { name: 'Remove Maintenance' }));
      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(saved()).toHaveLength(1));
      expect(saved()[0]!.body).toEqual({ checklistIds: [], lineItems: [{ name: 'Trip charge', description: '', quantity: 1, unitPriceCents: 1500 }] });
    });

    it('attaches one of the office’s own checklists from Add Checklist, by its id', async () => {
      const window_ = await edit();
      const add = within(window_).getByRole('button', { name: /Add Checklist/ });
      fireEvent.click(add);
      // Jobber's list, inside the window: a search box over the names, and no menu drawn over the page.
      const list = within(window_).getByRole('list', { name: 'Checklists to add' });
      fireEvent.change(within(window_).getByLabelText('Search checklists'), { target: { value: 'zzz' } });
      expect(within(list).getByText('No checklist by that name')).toBeInTheDocument();
      fireEvent.change(within(window_).getByLabelText('Search checklists'), { target: { value: 'hvac' } });
      fireEvent.click(within(list).getByRole('button', { name: 'HVAC Inspection' }));
      expect(within(window_).queryByLabelText('Search checklists')).not.toBeInTheDocument();
      expect(within(within(window_).getByRole('list', { name: 'Checklists on this visit' })).getByText('HVAC Inspection')).toBeInTheDocument();
      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(saved()).toHaveLength(1));
      expect(saved()[0]!.body).toEqual({ checklistIds: ['c-hvac'], lineItems: [] });
    });

    it('shows them in Visit details: the lines with their total, and the checklists by name', async () => {
      kept.extras = {
        checklists: [{ id: 'c-hvac', name: 'HVAC Inspection', questions: 1 }],
        lineItems: [{ name: 'Filter Change', description: '', quantity: 2, unitPriceCents: 3999 }],
      };
      const popup = open(row());
      fireEvent.click(within(popup).getByRole('button', { name: 'Details' }));
      const details = await screen.findByRole('dialog', { name: 'Visit details' });
      const lines = await within(details).findByRole('group', { name: 'Line items' });
      expect(lines).toHaveTextContent('Filter Change');
      expect(lines).toHaveTextContent('Total $79.98');
    });
  });

  // The office, 2026-12-22, of what the Schedule lacked beside Jobber: "we are putting jobber experience to
  // inspection app". Find a time said "not in this app yet".
  describe('Find a time', () => {
    const find = async (visit = row()) => {
      const popup = open(visit);
      fireEvent.click(within(popup).getByRole('button', { name: 'Find a time' }));
      const window_ = await screen.findByRole('dialog', { name: 'Find a time' });
      await within(window_).findByRole('list', { name: 'Who is free' });
      return window_;
    };
    const person = (window_: HTMLElement, name: string) =>
      within(within(window_).getByRole('list', { name: 'Who is free' }))
        .getAllByRole('listitem')
        .find((item) => within(item).queryByText(name))!;

    it('lists everybody on the Schedule that day with the hours they are free, and says who is on it now', async () => {
      const window_ = await find();
      expect(within(person(window_, 'Ada Lane')).getByText('· on it now')).toBeInTheDocument();
      // Its own visit does not stand in its way: both have the whole working day.
      expect(within(person(window_, 'Ada Lane')).getByRole('button', { name: '8:00 AM – 5:00 PM' })).toBeInTheDocument();
      expect(within(person(window_, 'Zoe Park')).getByRole('button', { name: '8:00 AM – 5:00 PM' })).toBeInTheDocument();
      expect(within(window_).getByRole('button', { name: 'Book' })).toBeDisabled();
      expect(sent.calls).toEqual([]);
    });

    it('books the visit in a stretch picked: its hours first, then the person it is given to', async () => {
      const window_ = await find();
      fireEvent.click(within(person(window_, 'Zoe Park')).getByRole('button', { name: '8:00 AM – 5:00 PM' }));
      fireEvent.change(within(window_).getByLabelText('Start'), { target: { value: '13:30' } });
      expect(within(window_).getByRole('status')).toHaveTextContent('Zoe Park, Dec 21, 2026, for 1 hour');
      fireEvent.click(within(window_).getByRole('button', { name: 'Book' }));

      await waitFor(() => expect(sent.calls).toHaveLength(2));
      expect(sent.calls[0]).toEqual({
        path: '/api/v1/admin/inspections/visit-1',
        method: 'PATCH',
        body: { startTime: '13:30', endTime: '14:30' },
      });
      expect(sent.calls[1]).toMatchObject({
        path: '/api/v1/admin/inspections/visit-1/reassign',
        method: 'POST',
        body: { technicianId: 't-zoe' },
      });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Find a time' })).not.toBeInTheDocument());
    });

    it('gives it hours and leaves who is on it alone when the same person is picked', async () => {
      const window_ = await find();
      fireEvent.click(within(person(window_, 'Ada Lane')).getByRole('button', { name: '8:00 AM – 5:00 PM' }));
      fireEvent.click(within(window_).getByRole('button', { name: 'Book' }));
      await waitFor(() => expect(sent.calls).toHaveLength(1));
      expect(sent.calls[0]!.body).toEqual({ startTime: '08:00', endTime: '09:00' });
    });

    it('refuses a start that does not leave room for the visit before the stretch ends, and sends nothing', async () => {
      const window_ = await find();
      fireEvent.click(within(person(window_, 'Zoe Park')).getByRole('button', { name: '8:00 AM – 5:00 PM' }));
      fireEvent.change(within(window_).getByLabelText('Start'), { target: { value: '16:30' } });
      fireEvent.click(within(window_).getByRole('button', { name: 'Book' }));
      expect(await within(window_).findByRole('alert')).toHaveTextContent('has to start by 4:00 PM');
      expect(sent.calls).toEqual([]);
    });

    it('moves it to another day when one is gone to, and sends that day with the hours', async () => {
      const window_ = await find();
      fireEvent.click(within(window_).getByRole('button', { name: 'The day after' }));
      await within(window_).findByRole('list', { name: 'Who is free' });
      fireEvent.click(within(person(window_, 'Ada Lane')).getByRole('button', { name: '8:00 AM – 5:00 PM' }));
      fireEvent.click(within(window_).getByRole('button', { name: 'Book' }));
      await waitFor(() => expect(sent.calls).toHaveLength(1));
      expect(sent.calls[0]!.body).toEqual({ scheduledAt: '2026-12-22', startTime: '08:00', endTime: '09:00' });
    });
  });

  // The office, 2026-12-22: "we are putting jobber experience to inspection app". The Notes tab said notes
  // were kept on the visit's own page, with a link there.
  it('has the office’s notes in Visit details, read when the Notes tab is opened and not before', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Details' }));
    const details = await screen.findByRole('dialog', { name: 'Visit details' });
    expect(sent.reads).toEqual([]);
    fireEvent.mouseDown(within(details).getByRole('tab', { name: 'Notes' }), { button: 0 });
    expect(await within(details).findByText('office notes of visit-1: Owner called. / Gate sticks.')).toBeInTheDocument();
    // What the technician added on the phone is above them (the office, 2026-12-28: "i cant see the note").
    expect(within(details).getByText('technician notes of visit-1')).toBeInTheDocument();
    expect(sent.reads).toEqual(['/api/v1/admin/inspections/visit-1']);
  });
});
