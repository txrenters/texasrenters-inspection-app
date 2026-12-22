import type { ChecklistItem } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { answersOfDrafts, ChecklistFillDialog, ON_THE_PHONE } from './checklist-fill-dialog';

/**
 * A checklist filled in on a visit (the office, 2026-12-22: "okay do it make
 * sure it is done"): each question with the box its kind takes, what is saved
 * shown again, and Save sending the answers whole. Everything invented.
 */

const line = (kind: ChecklistItem['kind'], label: string, options: string[] = []): ChecklistItem => ({ kind, label, options, required: false });
const ITEMS: ChecklistItem[] = [
  line('SECTION', 'Job#1:'),
  line('DROPDOWN', 'Description:', ['Repaired existing faucet', 'Needs a plumber']),
  line('SHORT_ANSWER', 'Time Spent:'),
  line('LONG_ANSWER', 'Other:'),
  line('CHECKBOX', 'Tenant was home'),
  line('NUMBER', 'Filters changed'),
  line('DATE', 'Come back on'),
  line('IMAGES', 'Photos'),
  line('SIGNATURE', 'Tenant signs'),
];

const server = vi.hoisted(() => ({
  answers: [] as unknown[],
  savedAt: null as string | null,
  calls: [] as Array<{ path: string; method: string; body: unknown }>,
  refuse: null as string | null,
}));
const granted = vi.hoisted(() => ({ keys: new Set<string>() }));
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: (key: string) => granted.keys.has(key) }) }));
vi.mock('@/lib/api', () => ({
  api: async (path: string, init: { method?: string; body?: string } = {}) => {
    const method = init.method ?? 'GET';
    server.calls.push({ path, method, body: init.body ? JSON.parse(init.body) : undefined });
    if (method === 'PUT' && server.refuse) throw new Error(server.refuse);
    return { checklist: { id: 'c-1', name: 'Maintenance', items: ITEMS }, answers: server.answers, savedAt: server.savedAt, savedBy: server.savedAt ? 'Ada Lane' : null };
  },
}));

const onClose = vi.fn();
const open = async () => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ChecklistFillDialog checklist={{ id: 'c-1', name: 'Maintenance' }} inspectionId="visit-1" onClose={onClose} />
    </QueryClientProvider>,
  );
  const window_ = await screen.findByRole('dialog', { name: 'Maintenance' });
  await within(window_).findByText('Job#1:');
  return window_;
};
const puts = () => server.calls.filter((call) => call.method === 'PUT');

beforeEach(() => {
  server.answers = [];
  server.savedAt = null;
  server.calls = [];
  server.refuse = null;
  granted.keys = new Set(['inspections:read', 'inspections:manage']);
  onClose.mockReset();
});

describe('filling in a checklist', () => {
  it('lays it out as its editor did: the section, each question with its box, and pictures and a signature for the phone', async () => {
    const window_ = await open();
    expect(within(window_).getByRole('heading', { name: 'Job#1:' })).toBeInTheDocument();
    expect(within(window_).getByLabelText('Time Spent:')).toHaveAttribute('type', 'text');
    expect(within(window_).getByLabelText('Filters changed')).toHaveAttribute('type', 'number');
    expect(within(window_).getByLabelText('Come back on')).toHaveAttribute('type', 'date');
    expect(within(window_).getByRole('checkbox', { name: 'Tenant was home' })).not.toBeChecked();
    expect(within(window_).getByRole('combobox', { name: 'Description:' })).toHaveTextContent('Choose an option');
    expect(within(window_).getAllByText(ON_THE_PHONE)).toHaveLength(2);
    expect(within(window_).getByText('Not filled in yet')).toBeInTheDocument();
    expect(server.calls).toEqual([{ path: '/api/v1/admin/inspections/visit-1/checklists/c-1', method: 'GET', body: undefined }]);
  });

  it('saves what was answered, each by its line’s place and words, a number as a number, and shuts', async () => {
    const window_ = await open();
    fireEvent.change(within(window_).getByLabelText('Time Spent:'), { target: { value: ' 45 minutes ' } });
    fireEvent.change(within(window_).getByLabelText('Other:'), { target: { value: 'Shut-off valve is seized.' } });
    fireEvent.click(within(window_).getByRole('checkbox', { name: 'Tenant was home' }));
    fireEvent.change(within(window_).getByLabelText('Filters changed'), { target: { value: '2' } });
    fireEvent.change(within(window_).getByLabelText('Come back on'), { target: { value: '2026-12-24' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]).toEqual({
      path: '/api/v1/admin/inspections/visit-1/checklists/c-1',
      method: 'PUT',
      body: {
        answers: [
          { index: 2, label: 'Time Spent:', value: '45 minutes' },
          { index: 3, label: 'Other:', value: 'Shut-off valve is seized.' },
          { index: 4, label: 'Tenant was home', value: true },
          { index: 5, label: 'Filters changed', value: 2 },
          { index: 6, label: 'Come back on', value: '2026-12-24' },
        ],
      },
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('opens with what is saved, and takes an answer away when its box is emptied or unticked', async () => {
    server.answers = [
      { index: 1, label: 'Description:', value: 'Needs a plumber' },
      { index: 2, label: 'Time Spent:', value: '45 minutes' },
      { index: 4, label: 'Tenant was home', value: true },
    ];
    server.savedAt = '2026-12-22T16:00:00.000Z';
    const window_ = await open();
    expect(within(window_).getByLabelText('Time Spent:')).toHaveValue('45 minutes');
    expect(within(window_).getByRole('checkbox', { name: 'Tenant was home' })).toBeChecked();
    expect(within(window_).getByRole('combobox', { name: 'Description:' })).toHaveTextContent('Needs a plumber');
    expect(within(window_).getByText(/3 of 6 answered · saved .* by Ada Lane/)).toBeInTheDocument();

    fireEvent.change(within(window_).getByLabelText('Time Spent:'), { target: { value: '' } });
    fireEvent.click(within(window_).getByRole('checkbox', { name: 'Tenant was home' }));
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    // The choice nobody touched is sent as it was; the two taken away are not sent.
    expect(puts()[0]!.body).toEqual({ answers: [{ index: 1, label: 'Description:', value: 'Needs a plumber' }] });
  });

  it('says why when the server refuses, and stays open', async () => {
    server.refuse = 'That checklist is not on this visit.';
    const window_ = await open();
    fireEvent.change(within(window_).getByLabelText('Time Spent:'), { target: { value: '45 minutes' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    expect(await within(window_).findByRole('alert')).toHaveTextContent('That checklist is not on this visit.');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows it and lets nothing be changed for somebody who only reads visits', async () => {
    granted.keys = new Set(['inspections:read']);
    const window_ = await open();
    expect(within(window_).getByLabelText('Time Spent:')).toBeDisabled();
    expect(within(window_).getByRole('checkbox', { name: 'Tenant was home' })).toBeDisabled();
    expect(within(window_).queryByRole('button', { name: 'Save' })).toBeNull();
    // The window's own ×, and the button where Cancel and Save were.
    expect(within(window_).getAllByRole('button', { name: 'Close' }).length).toBeGreaterThan(1);
    expect(within(window_).queryByRole('button', { name: 'Cancel' })).toBeNull();
  });
});

describe('the answers as they are saved', () => {
  it('leaves out an empty box and an unticked one, and never answers a section, pictures or a signature', () => {
    const drafts = new Map<number, string | boolean>([
      [0, 'ignored'],
      [2, '   '],
      [4, false],
      [5, '0'],
      [7, 'ignored'],
    ]);
    expect(answersOfDrafts(ITEMS, drafts)).toEqual({ answers: [{ index: 5, label: 'Filters changed', value: 0 }] });
  });

  it('refuses a number that is not one', () => {
    expect(answersOfDrafts(ITEMS, new Map([[5, 'two']]))).toEqual({ problem: 'Filters changed takes a number.' });
  });
});
