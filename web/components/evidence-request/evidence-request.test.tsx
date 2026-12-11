import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EvidenceRequestsCard } from './evidence-requests-card';
import { RequestEvidenceDialog } from './request-evidence-dialog';

/**
 * Asking the technician for more evidence, back on the inspection page
 * (2026-12-12). Ids and names invented.
 */

const create = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }));
const cancel = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
const requests = vi.hoisted(() => ({ data: [] as unknown[] }));

vi.mock('./office-photo-upload', () => ({ OfficePhotoUpload: () => <div>office upload form</div> }));
vi.mock('@/lib/queries', () => ({
  useAdminMutations: () => ({ createEvidenceRequest: create, cancelEvidenceRequest: cancel }),
  useAreaEvidenceSummary: () => ({
    data: {
      areas: [
        { id: 'area-kitchen', name: 'Kitchen', floorName: 'Ground Floor', propertyAreaId: 'catalog-kitchen' },
        { id: 'area-bedroom', name: 'Bedroom 1', floorName: null, propertyAreaId: 'catalog-bedroom' },
        { id: 'area-garage', name: 'Garage', floorName: 'Ground Floor', propertyAreaId: 'catalog-garage' },
      ],
    },
  }),
  useEvidenceRequests: () => requests,
}));
const checklist = vi.hoisted(() => ({ data: [] as { id: string; label: string }[] }));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => checklist }));
beforeEach(() => {
  create.mutate.mockReset();
  cancel.mutate.mockReset();
  requests.data = [];
  checklist.data = [];
});

describe('Request more evidence', () => {
  it('says the inspection stays done, and sends the area and what is needed', () => {
    render(<RequestEvidenceDialog inspectionId="insp-1" onClose={vi.fn()} technicianName="Sample Technician" />);

    // What the office asked about when this was taken away: it sent the job back.
    expect(screen.getByText(/The inspection stays done and its\s+Jobber visit stays complete/)).toBeInTheDocument();
    const send = screen.getByRole('button', { name: 'Send to Sample Technician' });
    expect(send).toBeDisabled();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Kitchen · Ground Floor' }));
    fireEvent.change(screen.getByLabelText('What is needed'), { target: { value: '  Photo under the sink.  ' } });
    fireEvent.click(send);

    expect(create.mutate.mock.calls[0]?.[0]).toEqual({
      id: 'insp-1',
      inspectionAreaIds: ['area-kitchen'],
      note: 'Photo under the sink.',
    });
  });

  it('asks for as many areas as are ticked, in one send, in the order they are listed', () => {
    render(<RequestEvidenceDialog inspectionId="insp-1" onClose={vi.fn()} technicianName="Sample Technician" />);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Garage · Ground Floor' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bedroom 1' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Kitchen · Ground Floor' }));
    // Ticked by mistake, and taken back.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bedroom 1' }));
    expect(screen.getByText('2 areas selected')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('What is needed'), { target: { value: 'Wide shot of each wall.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to Sample Technician' }));

    expect(create.mutate).toHaveBeenCalledTimes(1);
    expect(create.mutate.mock.calls[0]?.[0]).toEqual({
      id: 'insp-1',
      inspectionAreaIds: ['area-kitchen', 'area-garage'],
      note: 'Wide shot of each wall.',
    });
  });

  it('offers checklist items for one area only, and drops them when a second is ticked', () => {
    checklist.data = [{ id: 'item-sink', label: 'Sink' }];
    render(<RequestEvidenceDialog inspectionId="insp-1" onClose={vi.fn()} technicianName="Sample Technician" />);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Kitchen · Ground Floor' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sink' }));
    expect(screen.getByText('1 item selected')).toBeInTheDocument();

    // Sink is the kitchen's; a garage request cannot carry it.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Garage · Ground Floor' }));
    expect(screen.queryByRole('checkbox', { name: 'Sink' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('What is needed'), { target: { value: 'Retake both.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to Sample Technician' }));
    expect(create.mutate.mock.calls[0]?.[0]).toEqual({
      id: 'insp-1',
      inspectionAreaIds: ['area-kitchen', 'area-garage'],
      note: 'Retake both.',
    });
  });

  it('lets the office add the photos itself instead of asking', () => {
    render(<RequestEvidenceDialog inspectionId="insp-1" onClose={vi.fn()} technicianName="Sample Technician" />);

    expect(screen.getByRole('button', { name: 'Ask the technician' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Upload it myself' }));

    expect(screen.getByText('office upload form')).toBeInTheDocument();
    expect(screen.queryByLabelText('What is needed')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send to Sample Technician' })).not.toBeInTheDocument();
  });

  it('says so when nobody is assigned to receive it', () => {
    render(<RequestEvidenceDialog inspectionId="insp-1" onClose={vi.fn()} technicianName={null} />);

    expect(screen.getByText(/Nobody is assigned to this inspection/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save request' })).toBeInTheDocument();
  });
});

describe('Requests to the technician', () => {
  const request = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
    id,
    inspectionId: 'insp-1',
    inspectionAreaId: 'area-kitchen',
    checklistItemIds: [],
    note: `Note ${id}`,
    status,
    requestedAt: '2026-12-12T15:00:00.000Z',
    resolvedAt: null,
    inspectionArea: { propertyArea: { name: 'Kitchen' } },
    ...extra,
  });

  it('draws nothing for an inspection nobody has asked anything of', () => {
    const { container } = render(<EvidenceRequestsCard canManage inspectionId="insp-1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows what is waiting and what the technician captured, and never a withdrawn one', () => {
    requests.data = [
      request('one', 'OPEN'),
      request('two', 'RESOLVED', { resolvedAt: '2026-12-12T18:00:00.000Z' }),
      request('three', 'CANCELLED'),
    ];
    render(<EvidenceRequestsCard canManage inspectionId="insp-1" />);

    expect(screen.getByText('1 waiting on the technician')).toBeInTheDocument();
    expect(screen.getByText('Note one')).toBeInTheDocument();
    expect(screen.getByText('Note two')).toBeInTheDocument();
    expect(screen.queryByText('Note three')).not.toBeInTheDocument();
    expect(screen.getByText('Waiting')).toBeInTheDocument();
    expect(screen.getByText('Captured')).toBeInTheDocument();

    // Only a request still waiting can be withdrawn.
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    expect(cancel.mutate).toHaveBeenCalledWith({ requestId: 'one', inspectionId: 'insp-1' });
  });

  it('offers no Withdraw to somebody who may only read', () => {
    requests.data = [request('one', 'OPEN')];
    render(<EvidenceRequestsCard canManage={false} inspectionId="insp-1" />);

    expect(screen.queryByRole('button', { name: 'Withdraw' })).not.toBeInTheDocument();
  });
});
