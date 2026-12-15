import type { AdminInspection } from '@texasrenters/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ReportDetailsCard } from './report-details-card';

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

const show = (over: Partial<AdminInspection> = {}) =>
  render(<ReportDetailsCard inspection={{ id: 'insp-1', reportTitle: null, reportDate: null, ...over } as AdminInspection} />);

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

    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: ' Move-out re-walk ' } });
    fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: '2026-12-12' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Walked on the 12th' } });
    expect(save.disabled).toBe(false);

    fireEvent.click(save);
    expect(mutation.mutate).toHaveBeenCalledWith(
      { id: 'insp-1', reportTitle: 'Move-out re-walk', reportDate: '2026-12-12', reason: 'Walked on the 12th' },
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
