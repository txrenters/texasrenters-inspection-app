import type { Checklist } from '@texasrenters/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ChecklistsPage from './page';

/**
 * Settings > Checklists (the office, 2026-12-22, with Jobber's page on screen:
 * "can we have this feature in our app?"): the list with what attaches by
 * itself, the search, and the editor that makes and changes one. Invented.
 */
const hooks = vi.hoisted(() => ({ useChecklists: vi.fn(), useChecklistMutations: vi.fn() }));
const granted = vi.hoisted(() => ({ keys: new Set<string>() }));
vi.mock('@/lib/checklists', () => hooks);
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: (key: string) => granted.keys.has(key) }) }));

const idle = () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, isError: false, error: null });
const openMenu = (button: HTMLElement) => fireEvent.pointerDown(button, { button: 0, pointerId: 1, pointerType: 'mouse' });

const MAINTENANCE: Checklist = {
  id: 'c-maint',
  name: 'Maintenance',
  autoAttachJobs: true,
  items: [
    { kind: 'SECTION', label: 'Job#1:', options: [], required: false },
    { kind: 'DROPDOWN', label: 'Description:', options: ['Repaired existing faucet', 'Needs a plumber'], required: false },
    { kind: 'SHORT_ANSWER', label: 'Time Spent:', options: [], required: false },
  ],
  updatedAt: '2026-12-22T15:00:00.000Z',
};
const HVAC: Checklist = { id: 'c-hvac', name: 'HVAC Inspection', autoAttachJobs: false, items: [], updatedAt: '2026-12-22T15:00:00.000Z' };

let mutations: { create: ReturnType<typeof idle>; update: ReturnType<typeof idle>; remove: ReturnType<typeof idle> };

beforeEach(() => {
  granted.keys = new Set(['inspections:read', 'inspections:manage']);
  mutations = { create: idle(), update: idle(), remove: idle() };
  hooks.useChecklistMutations.mockReturnValue(mutations);
  hooks.useChecklists.mockReturnValue({ isLoading: false, isError: false, data: [MAINTENANCE, HVAC] });
});

const rows = () =>
  within(screen.getByRole('table', { name: 'Checklists' }))
    .getAllByRole('rowheader')
    .map((cell) => cell.textContent);

describe('Settings > Checklists', () => {
  it('lists them by name, with how many questions each asks and which attach to new jobs', () => {
    render(<ChecklistsPage />);
    expect(rows()).toEqual(['HVAC Inspection', 'Maintenance']);
    const maintenance = screen.getByRole('row', { name: /Maintenance/ });
    expect(within(maintenance).getByText('Jobs')).toBeInTheDocument();
    // A section is not a question.
    expect(within(maintenance).getByText('2')).toBeInTheDocument();
    expect(within(screen.getByRole('row', { name: /HVAC Inspection/ })).queryByText('Jobs')).toBeNull();
  });

  it('turns the order round from the Name heading, and searches by name', () => {
    render(<ChecklistsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Name' }));
    expect(rows()).toEqual(['Maintenance', 'HVAC Inspection']);
    fireEvent.change(screen.getByLabelText('Search checklists'), { target: { value: 'hvac' } });
    expect(rows()).toEqual(['HVAC Inspection']);
  });

  it('makes a new one from New Checklist: a title, the switch, a section and a dropdown with its choices', () => {
    render(<ChecklistsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'New Checklist' }));
    const editor = screen.getByRole('dialog', { name: 'New Checklist' });
    fireEvent.change(within(editor).getByLabelText('Form title'), { target: { value: 'Pest control' } });
    fireEvent.click(within(editor).getByRole('switch', { name: 'Automatically attach to new jobs' }));
    fireEvent.click(within(editor).getByRole('button', { name: 'Add section' }));
    fireEvent.change(within(editor).getByLabelText('Section 1'), { target: { value: 'Kitchen' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Dropdown (single choice)' }));
    fireEvent.change(within(editor).getByLabelText('Question 2'), { target: { value: 'What was found' } });
    fireEvent.change(within(editor).getByLabelText('Choices of question 2'), { target: { value: 'Ants\n\n Roaches ' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));

    expect(mutations.create.mutate).toHaveBeenCalledWith(
      {
        name: 'Pest control',
        autoAttachJobs: true,
        items: [
          { kind: 'SECTION', label: 'Kitchen', options: [], required: false },
          { kind: 'DROPDOWN', label: 'What was found', options: ['Ants', 'Roaches'], required: false },
        ],
      },
      expect.anything(),
    );
  });

  it('offers Jobber’s eight kinds of question, in its order', () => {
    render(<ChecklistsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'New Checklist' }));
    const side = within(screen.getByRole('complementary', { name: 'Manage checklist' }));
    expect(side.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Add section',
      'Short answer',
      'Long answer',
      'Dropdown (single choice)',
      'Checkbox',
      'Numerical answer',
      'Upload images',
      'Date picker',
      'Signature',
    ]);
  });

  it('says what is missing and sends nothing: no title, and a dropdown with no choices', () => {
    render(<ChecklistsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'New Checklist' }));
    const editor = screen.getByRole('dialog', { name: 'New Checklist' });
    fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));
    expect(within(editor).getByRole('alert')).toHaveTextContent('Give the checklist a name.');
    fireEvent.change(within(editor).getByLabelText('Form title'), { target: { value: 'Pest control' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Dropdown (single choice)' }));
    fireEvent.change(within(editor).getByLabelText('Question 1'), { target: { value: 'What was found' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));
    expect(within(editor).getByRole('alert')).toHaveTextContent('Give a dropdown at least one choice.');
    expect(mutations.create.mutate).not.toHaveBeenCalled();
  });

  it('opens one from its name with what it holds, moves a line up, removes one, and saves the change', () => {
    render(<ChecklistsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Maintenance' }));
    const editor = screen.getByRole('dialog', { name: 'Edit Maintenance' });
    expect(within(editor).getByLabelText('Form title')).toHaveValue('Maintenance');
    expect(within(editor).getByRole('switch', { name: 'Automatically attach to new jobs' })).toBeChecked();
    expect(within(editor).getByLabelText('Choices of question 2')).toHaveValue('Repaired existing faucet\nNeeds a plumber');
    fireEvent.click(within(editor).getByRole('button', { name: 'Move line 3 up' }));
    fireEvent.click(within(editor).getByRole('button', { name: 'Remove line 3' }));
    fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));

    expect(mutations.update.mutate).toHaveBeenCalledWith(
      {
        id: 'c-maint',
        input: {
          name: 'Maintenance',
          autoAttachJobs: true,
          items: [
            { kind: 'SECTION', label: 'Job#1:', options: [], required: false },
            { kind: 'SHORT_ANSWER', label: 'Time Spent:', options: [], required: false },
          ],
        },
      },
      expect.anything(),
    );
  });

  it('asks before deleting one from its dots', async () => {
    render(<ChecklistsPage />);
    openMenu(screen.getByRole('button', { name: 'More actions for HVAC Inspection' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(mutations.remove.mutate).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the checklist' }));
    expect(mutations.remove.mutate).toHaveBeenCalledWith('c-hvac');
  });

  it('shows the list and no way to change it to somebody who only reads visits', () => {
    granted.keys = new Set(['inspections:read']);
    render(<ChecklistsPage />);
    expect(rows()).toEqual(['HVAC Inspection', 'Maintenance']);
    expect(screen.queryByRole('button', { name: 'New Checklist' })).toBeNull();
    expect(screen.queryByRole('button', { name: /More actions/ })).toBeNull();
  });
});
