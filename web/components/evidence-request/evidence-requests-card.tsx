'use client';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@/lib/format';
import { useAdminMutations, useEvidenceRequests } from '@/lib/queries';

/**
 * What the office has asked the technician to go back for, and where each
 * request stands: waiting, or marked captured by the technician. Nothing is
 * drawn for an inspection nobody has asked anything of.
 *
 * A request the technician marked captured stays listed: it is how the office
 * knows to look at the area again, and the report opened next has the photos.
 */
export function EvidenceRequestsCard({
  inspectionId,
  canManage,
}: {
  inspectionId: string;
  /** `inspections:manage`: may withdraw a request still waiting. */
  canManage: boolean;
}) {
  const requests = useEvidenceRequests(inspectionId);
  const { cancelEvidenceRequest } = useAdminMutations();
  const shown = (requests.data ?? []).filter((request) => request.status !== 'CANCELLED');
  if (!shown.length) return null;
  const waiting = shown.filter((request) => request.status === 'OPEN').length;

  return (
    <section aria-label="Requests to the technician" className="bg-card space-y-3 rounded-xl border p-5">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Requests to the technician</h2>
        <p className="text-muted-foreground text-sm">
          {waiting ? `${waiting} waiting on the technician` : 'All captured'}
        </p>
      </header>
      <ul className="grid gap-2">
        {shown.map((request) => (
          <li className="flex items-start justify-between gap-3 rounded-lg border p-3" key={request.id}>
            <div className="min-w-0 space-y-1">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                {request.inspectionArea.propertyArea.name}
                <Badge appearance="pill" variant={request.status === 'OPEN' ? 'warning' : 'success'}>
                  {request.status === 'OPEN' ? 'Waiting' : 'Captured'}
                </Badge>
              </p>
              {/* Empty means the whole area, and saying so is clearer than an
                  absent list the reviewer has to interpret. */}
              <p className="text-muted-foreground text-xs">
                {request.checklistItemIds.length
                  ? `${request.checklistItemIds.length} checklist item${request.checklistItemIds.length === 1 ? '' : 's'}`
                  : 'Whole area'}
                {' · asked '}
                {formatDateTime(request.requestedAt)}
                {request.status !== 'OPEN' && request.resolvedAt
                  ? ` · captured ${formatDateTime(request.resolvedAt)}`
                  : ''}
              </p>
              <p className="text-sm whitespace-pre-line">{request.note}</p>
            </div>
            {canManage && request.status === 'OPEN' ? (
              <Button
                disabled={cancelEvidenceRequest.isPending}
                onClick={() => cancelEvidenceRequest.mutate({ requestId: request.id, inspectionId })}
                size="sm"
                type="button"
                variant="ghost"
              >
                Withdraw
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
