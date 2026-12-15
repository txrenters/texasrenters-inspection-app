import { isFinishedStatus, type AdminInspection, type JobberJobDetails, type JobberJobStanding } from '@texasrenters/shared';

/**
 * A job or inspection of this app, as Jobber's job page lays a job out (the
 * office, 2026-12-15: "we are removing jobber ... the job details to be
 * exactly look like jobber, inspection or not").
 *
 * For a job Jobber does not have -- one made in this app, or every job once
 * Jobber is gone -- and for one Jobber could not be read for. Built from the
 * record the page already holds: nothing is asked of the server or of Jobber.
 * What only Jobber keeps (line items, tracked time, expenses, costs, its
 * notes) is empty here, and the page says so in words.
 */
export function jobOfInspection(
  item: AdminInspection,
  about: {
    /** What the job is called when it has no title of its own: "Move-in inspection". */
    kind: string;
    /** Who is on it now; null for nobody. */
    technician: string | null;
    /** The Texas day today, `YYYY-MM-DD`. */
    today: string;
  },
): JobberJobDetails {
  const day = item.scheduledAt ? item.scheduledAt.slice(0, 10) : null;
  const done = isFinishedStatus(item.status);
  const standing: JobberJobStanding = done
    ? 'COMPLETED'
    : !day
      ? 'UNSCHEDULED'
      : day < about.today
        ? 'LATE'
        : day === about.today
          ? 'TODAY'
          : 'UPCOMING';
  const building = item.propertywareBuilding ?? null;
  const locality = [building?.city, building?.state].filter(Boolean).join(', ');
  return {
    jobberJobId: item.jobberJobId ?? '',
    // Jobber's number where it has the job; else this app's own, or the work order's.
    number: item.jobberJobNumber ?? item.job?.number ?? (item.workOrderNumber ? `WO ${item.workOrderNumber}` : null),
    title: item.job?.title?.trim() || item.jobberVisitTitle?.trim() || about.kind,
    jobType: 'ONE_OFF',
    jobStatus: null,
    standing,
    startDate: day,
    endDate: day,
    completedAt: null,
    total: null,
    instructions: item.jobberVisitDetails ?? null,
    client: building?.name ?? null,
    clientId: null,
    addressLines: [building?.addressLine1, locality].filter((line): line is string => Boolean(line)),
    url: null,
    lineItems: [],
    visits: [
      {
        jobberVisitId: item.id,
        title: item.jobberVisitTitle?.trim() || about.kind,
        instructions: null,
        date: day,
        startAt: null,
        completed: done,
        team: about.technician ? [about.technician] : [],
      },
    ],
    notes: [],
    notesTotal: 0,
    noteFiles: [],
    noteFilesTotal: 0,
    labor: [],
    expenses: [],
    costing: null,
    invoices: [],
    readAt: new Date(0).toISOString(),
  };
}
