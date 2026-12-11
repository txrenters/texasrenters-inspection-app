'use client';

import { MOVE_IN_REPORT_NAME } from '@texasrenters/shared';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { useAdminMutations } from '@/lib/queries';

/**
 * The job's report, as a tenant or owner reads it, in a tab of its own. Until
 * now the only way to read it from the job was to create a share link.
 */
export function OpenReportButton({
  inspectionId,
  primary,
  needsReview,
  label = 'Open report',
}: {
  inspectionId: string;
  /** The page's one filled button, where opening the report is the next thing to do. */
  primary?: boolean;
  /** A move-in's second report, for the office; see `MoveInReportButtons`. */
  needsReview?: boolean;
  label?: string;
}) {
  const { openReport } = useAdminMutations();

  function open() {
    // Opened now, not on the answer: a tab opened later is no longer the click's
    // doing, and the browser blocks it as a popup.
    const tab = window.open('', '_blank');
    openReport.mutate({ id: inspectionId, needsReview }, {
      onSuccess: ({ sharePath }) => {
        if (tab) tab.location.href = sharePath;
        else window.location.assign(sharePath);
      },
      onError: (error) => {
        tab?.close();
        toast.error('The report did not open', { description: error.message });
      },
    });
  }

  return (
    <Button disabled={openReport.isPending} onClick={open} variant={primary ? 'default' : 'outline'}>
      {label}
    </Button>
  );
}

/**
 * A move-in has two reports (the office, 2026-12-12). "Good report" is the one
 * it has always had: the house as the tenant receives it, which an owner is
 * sent and the move-out is later compared with. "Needs review report" is the
 * office's: what the walkthrough said is not in good order, to check the
 * make-ready against. Only the first can be sent by link.
 */
export function MoveInReportButtons({ inspectionId }: { inspectionId: string }) {
  return (
    <>
      <OpenReportButton inspectionId={inspectionId} label={`${MOVE_IN_REPORT_NAME.good} report`} primary />
      <OpenReportButton
        inspectionId={inspectionId}
        label={`${MOVE_IN_REPORT_NAME.needsReview} report`}
        needsReview
      />
    </>
  );
}
