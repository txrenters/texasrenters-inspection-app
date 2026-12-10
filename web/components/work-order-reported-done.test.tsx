import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkOrderReportedDoneNote } from './work-order-reported-done';

/**
 * A work order whose notes or messages say the work was done (the office,
 * 2026-12-10, with work order 44871). Sentences and ids invented.
 */

const state = vi.hoisted(() => ({
  permissions: new Set<string>(),
  dismissed: [] as string[],
}));

vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: (name: string) => state.permissions.has(name) }) }));
vi.mock('@/lib/queries', () => ({
  useDismissWorkOrderDoneReading: () => ({
    isPending: false,
    mutate: (id: string, options?: { onSuccess?: () => void }) => {
      state.dismissed.push(id);
      options?.onSuccess?.();
    },
  }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const NOTE = { quote: 'Furnace now heats properly. Job is complete.', source: 'NOTE' as const, saidOn: '2026-12-02T18:00:00.000Z' };

beforeEach(() => {
  state.permissions = new Set(['inspections:read', 'inspections:assign']);
  state.dismissed = [];
});

describe('WorkOrderReportedDoneNote', () => {
  it('says the notes say it is done, when, and in which words', () => {
    render(<WorkOrderReportedDoneNote inspectionId="visit-1" reportedDone={NOTE} />);
    expect(screen.getByText(/^Notes say done · /)).toHaveTextContent('Dec');
    expect(screen.getByText(NOTE.quote)).toBeInTheDocument();
  });

  it('says so of the messages when the sentence is in their summary', () => {
    render(<WorkOrderReportedDoneNote inspectionId="visit-1" reportedDone={{ ...NOTE, source: 'MESSAGES', saidOn: null }} />);
    expect(screen.getByText('Messages say done')).toBeInTheDocument();
  });

  it('puts it back on "Not done", without opening the row under it', () => {
    const row = vi.fn();
    render(
      <div onClick={row}>
        <WorkOrderReportedDoneNote inspectionId="visit-1" reportedDone={NOTE} />
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Not done' }));
    expect(state.dismissed).toEqual(['visit-1']);
    expect(row).not.toHaveBeenCalled();
  });

  it('offers no "Not done" to someone who may not assign', () => {
    state.permissions = new Set(['inspections:read']);
    render(<WorkOrderReportedDoneNote inspectionId="visit-1" reportedDone={NOTE} />);
    expect(screen.queryByRole('button', { name: 'Not done' })).not.toBeInTheDocument();
  });
});
