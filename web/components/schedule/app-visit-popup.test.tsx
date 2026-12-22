import type { JobberDayRow } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CalendarVisit } from './calendar-visit';

/**
 * The popup of a visit only this app has (the office, 2026-12-21: "i want all
 * pop up to be the same we cant rely on jobber since we are trying to remove
 * it, the reason we are syncing because they are still using jobber now").
 * It is the popup a Jobber visit has, and what it changes is saved in this
 * app, through the requests the visit's own page already makes. Everything
 * here is invented.
 */

const sent = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method: string | undefined; body: unknown }> }));
/** IT tools > Switches, as the server has them. */
const switches = vi.hoisted(() => ({ appVisitScheduleLater: false }));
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
    if (!init.method && path.endsWith('/it-switches')) return { ...switches };
    // The day as the calendar reads it: who is on the Schedule, and (here) nothing else on it.
    if (!init.method) return { rows: [], technicians: [], team: [{ technicianId: 't-ada', name: 'Ada Lane' }, { technicianId: 't-zoe', name: 'Zoe Park' }] };
    sent.calls.push({ path, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    return {};
  },
}));
vi.mock('sonner', () => ({ toast: { success: () => undefined, error: () => undefined } }));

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

const open = (visit: JobberDayRow) => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CalendarVisit date="2026-12-21" row={visit} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /12 Sample St/ }));
  return screen.getByRole('dialog');
};

beforeEach(() => {
  sent.calls = [];
  switches.appVisitScheduleLater = false;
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

    it('with the switch on, takes the technician off when Save is pressed, and leaves the day and hours alone', async () => {
      switches.appVisitScheduleLater = true;
      const window = await edit();
      await waitFor(() => expect(later(window)).toBeEnabled());
      fireEvent.click(later(window));
      expect(within(window).getByText('Saving takes Ada Lane off this visit, and it goes to Unscheduled.')).toBeInTheDocument();
      // No day and no hours are its to give once it is for later.
      expect(within(window).getByLabelText('Start date')).toBeDisabled();
      expect(within(window).getByLabelText('Start time')).toBeDisabled();
      expect(within(window).getByRole('checkbox', { name: 'Anytime' })).toBeDisabled();
      expect(sent.calls).toEqual([]);
      fireEvent.click(within(window).getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(sent.calls).toHaveLength(1));
      expect(sent.calls[0]).toMatchObject({ path: '/api/v1/admin/inspections/visit-1/unassign', method: 'POST' });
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

    it('with the switch on, has nothing to tick on a visit nobody is on', async () => {
      switches.appVisitScheduleLater = true;
      const window = await edit(row({ technicianId: null, here: { startAt: null, technician: null } }));
      expect(await within(window).findByText('Nobody is on this visit: it is in Unscheduled already.')).toBeInTheDocument();
      expect(later(window)).toBeDisabled();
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
});
