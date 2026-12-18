'use client';

import type { WorkOrderReportedDone } from '@texasrenters/shared';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { usePermissions } from '@/lib/auth';
import { formatScheduledDate } from '@/lib/format';
import { useDismissWorkOrderDoneReading } from '@/lib/queries';

/**
 * A work order whose notes or messages say the work was done, as the AI read
 * them (the office, 2026-12-10, with work order 44871: "Job is complete." in a
 * vendor's note while the maintenance app still had it "Open / Scheduled"):
 * the sentence, where it is and when it was said. Such a work order is kept
 * out of Unscheduled and the matcher until somebody says "Not done" here.
 *
 * Nothing is changed in Jobber or the maintenance app; it is closed there by
 * a person, as before.
 */
export function WorkOrderReportedDoneNote({
  inspectionId,
  reportedDone,
}: {
  inspectionId: string;
  reportedDone: WorkOrderReportedDone;
}) {
  const canAssign = usePermissions().has('inspections:assign');
  const dismiss = useDismissWorkOrderDoneReading();
  const where =
    reportedDone.source === 'MESSAGES'
      ? 'Messages say done'
      : reportedDone.source === 'JOBBER'
        ? 'Jobber note says done'
        : 'Notes say done';
  return (
    <div className="grid max-w-80 gap-1 text-xs">
      <span className="text-success font-medium">
        {where}
        {reportedDone.saidOn ? ` · ${formatScheduledDate(reportedDone.saidOn)}` : ''}
      </span>
      <q className="text-muted-foreground line-clamp-2 italic" title={reportedDone.quote}>
        {reportedDone.quote}
      </q>
      {canAssign ? (
        // Above the row's own stretched button, which otherwise takes the click.
        <Button
          className="relative z-10 h-6 w-fit px-2 text-xs"
          disabled={dismiss.isPending}
          onClick={(event) => {
            event.stopPropagation();
            dismiss.mutate(inspectionId, {
              onSuccess: () => toast.success('Back to waiting', { description: 'It is in Unscheduled again.' }),
              onError: (error) => toast.error(error instanceof Error ? error.message : 'It could not be put back.'),
            });
          }}
          size="sm"
          variant="outline"
        >
          {dismiss.isPending ? 'Putting back…' : 'Not done'}
        </Button>
      ) : null}
    </div>
  );
}
