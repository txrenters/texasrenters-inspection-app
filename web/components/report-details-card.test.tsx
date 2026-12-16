import type { AdminInspection } from '@texasrenters/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ReportDetailsCard, ReportDetailsDialog, typeNamedIn } from './report-details-card';

/** The report's title and date in the side panel (2026-12-15). Everything here is invented. */

const access = vi.hoisted(() => ({ permissions: ['inspections:manage'] }));
const mutation = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }));

vi.mock('@/lib/auth', () => ({
  usePermissions: () => ({ has: (key: string) => access.permissions.includes(key) }),
}));
vi.mock('@/lib/queries', () => ({ useAdminMutations: () => ({ updateReportDetails: mutation }) }));
vi.mock('@/lib/clock', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  businessToday: () => '2026-12-15',
}));

const base = { id: 'insp-1', inspectionType: 'MOVE_IN', scheduledAt: '2026-12-10T00:00:00.000Z', reportTitle: null, reportDate: null } as unknown as AdminInspection;

const show = (over: Partial<AdminInspection> = {}) =>
  render(<ReportDetailsCard inspection={{ ...base, ...over } as AdminInspection} />);

beforeEach(() => {
  access.permissions = ['inspections:manage'];
  mutation.mutate.mockReset();
});

describe('the Report card', () => {
  it("says the report prints the form's name and the completion day until the office sets its own", () => {
    show();
    expect(screen.getByText("The form's name")).toBeTruthy();
    expect(screen.getByText('The day it was completed')).toBeTruthy();
  });

  it('shows what the office set', () => {
    show({ reportTitle: 'Move-out re-walk', reportDate: '2026-12-12' });
    expect(screen.getByText('Move-out re-walk')).toBeTruthy();
    expect(screen.queryByText('The day it was completed')).toBeNull();
  });

  it('offers no change without inspections:manage', () => {
    access.permissions = ['inspections:read'];
    show();
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
  });

  it('saves a new title and date with the reason, and only once something changed and a reason is given', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    const dialog = screen.getByRole('dialog');
    const save = within(dialog).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: '  Re-walk, unit B  ' } });
    fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: '2026-12-12' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Walked on the 12th' } });
    expect(save.disabled).toBe(false);

    fireEvent.click(save);
    expect(mutation.mutate).toHaveBeenCalledWith(
      { id: 'insp-1', reportTitle: 'Re-walk, unit B', reportDate: '2026-12-12', reason: 'Walked on the 12th' },
      expect.anything(),
    );
  });

  it('refuses a date after today', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: '2026-12-16' } });
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Tomorrow' } });
    expect(within(dialog).getByText('A report cannot be dated after today.')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the pencil beside one item (2026-12-15)', () => {
  const open = (field: 'title' | 'date') =>
    render(<ReportDetailsDialog field={field} inspection={base} onClose={vi.fn()} />);

  it('beside the title asks for the title alone, and sends only the title', () => {
    open('title');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Change the title')).toBeTruthy();
    expect(within(dialog).queryByLabelText('Date')).toBeNull();
    // Empty, it prints what the job is.
    expect((within(dialog).getByLabelText('Title') as HTMLInputElement).placeholder).toBe('Move-in inspection');
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Move-in, unit B' } });
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Two units' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(mutation.mutate).toHaveBeenCalledWith(
      { id: 'insp-1', reportTitle: 'Move-in, unit B', reason: 'Two units' },
      expect.anything(),
    );
  });

  it('beside the date asks for the date alone, and leaves the title as it is', () => {
    open('date');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Change the date')).toBeTruthy();
    expect(within(dialog).queryByLabelText('Title')).toBeNull();
    // It starts on the day shown beside the pencil, not empty.
    expect((within(dialog).getByLabelText('Date') as HTMLInputElement).value).toBe('2026-12-10');
    fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: '2026-12-12' } });
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Walked on the 12th' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(mutation.mutate).toHaveBeenCalledWith(
      { id: 'insp-1', reportDate: '2026-12-12', reason: 'Walked on the 12th' },
      expect.anything(),
    );
  });
});

describe('the type changes with the title (2026-12-16)', () => {
  const open = (over: Partial<AdminInspection> = {}) =>
    render(<ReportDetailsDialog field="title" inspection={{ ...base, ...over } as AdminInspection} onClose={vi.fn()} />);
  const pressed = (dialog: HTMLElement, name: string) =>
    within(dialog).getByRole('button', { name }).getAttribute('aria-pressed');

  it('reads the type from the words typed', () => {
    expect(typeNamedIn('Move out inspection')).toBe('MOVE_OUT');
    expect(typeNamedIn('Zone 2 - Move-Out')).toBe('MOVE_OUT');
    expect(typeNamedIn('Move in inspection')).toBe('MOVE_IN');
    expect(typeNamedIn('Movein')).toBe('MOVE_IN');
    // Neither, or both: the office says which.
    expect(typeNamedIn('Re-walk, unit B')).toBeNull();
    expect(typeNamedIn('Move-in after the move-out')).toBeNull();
    // "Moved in" is not a type.
    expect(typeNamedIn('Tenant moved into unit B')).toBeNull();
  });

  it('renaming a move-in to "Move out inspection" makes it a move-out, says what follows, and sends the type', () => {
    open();
    const dialog = screen.getByRole('dialog');
    expect(pressed(dialog, 'Move-in')).toBe('true');
    expect(within(dialog).queryByText('This becomes a move-out inspection.')).toBeNull();

    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Move out inspection' } });
    expect(pressed(dialog, 'Move-out')).toBe('true');
    expect(within(dialog).getByText('This becomes a move-out inspection.')).toBeTruthy();
    expect(
      within(dialog).getByText('Every title that says “Move in” becomes “Move out”, here and on the job and visit in Jobber.'),
    ).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'It was the move-out walk' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(mutation.mutate).toHaveBeenCalledWith(
      { id: 'insp-1', reportTitle: 'Move out inspection', inspectionType: 'MOVE_OUT', reason: 'It was the move-out walk' },
      expect.anything(),
    );
  });

  it("the office's own pick wins over the words, and keeping the type sends none", () => {
    open();
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Move out inspection' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move-in' }));
    expect(pressed(dialog, 'Move-in')).toBe('true');
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Only the words' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(mutation.mutate).toHaveBeenCalledWith(
      { id: 'insp-1', reportTitle: 'Move out inspection', reason: 'Only the words' },
      expect.anything(),
    );
  });

  it('a type picked with the title unchanged is a change worth saving', () => {
    open({ inspectionType: 'MOVE_OUT', reportTitle: 'Move out inspection' } as Partial<AdminInspection>);
    const dialog = screen.getByRole('dialog');
    const save = within(dialog).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Back to the move-in' } });
    expect(save.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move-in' }));
    expect(within(dialog).getByText('This becomes a move-in inspection.')).toBeTruthy();
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(mutation.mutate).toHaveBeenCalledWith(
      { id: 'insp-1', reportTitle: 'Move out inspection', inspectionType: 'MOVE_IN', reason: 'Back to the move-in' },
      expect.anything(),
    );
  });

  it('offers no type on any other kind of job, whatever the title says', () => {
    open({ inspectionType: 'OCCUPIED' } as Partial<AdminInspection>);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('group', { name: 'Type' })).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Move out inspection' } });
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Words only' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(mutation.mutate).toHaveBeenCalledWith(
      { id: 'insp-1', reportTitle: 'Move out inspection', reason: 'Words only' },
      expect.anything(),
    );
  });

  it('beside the date, the type is not asked', () => {
    render(<ReportDetailsDialog field="date" inspection={base} onClose={vi.fn()} />);
    expect(within(screen.getByRole('dialog')).queryByRole('group', { name: 'Type' })).toBeNull();
  });
});
