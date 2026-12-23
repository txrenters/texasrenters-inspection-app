import { workOrderNumberIn } from './work-order-jobber-job-finder';

/**
 * The Jobber job of a work order, from the visits the sync already stored
 * (2026-12-23).
 *
 * Work orders 45018 and 44932 waited under "No Jobber job" for days with their
 * Jobber jobs done: 21350, "21586 Jordan Pond Rdg - Zone 1 - HVAC - #45018",
 * completed the day before, and 21314, "... - Winterization - #44932". The
 * job finder (`work-order-jobber-job-finder.ts`), which asks Jobber for the
 * jobs that changed, had linked nothing in production in a week and said
 * nothing in its log -- while this app's own copy of each job's visit sat in
 * `JobberVisitImport`, with the job's id and the title ending in the number.
 *
 * So a work order with no job takes the job of a stored visit whose title
 * ends in its number, by the finder's own rules: one job for the number, one
 * open work order with it, and a job no work order already has. Anything else
 * is for a person to say. A visit deleted in Jobber, or ruled out by the
 * office, is not read.
 *
 * Pure, over rows this app holds: nothing asks Jobber.
 */

export interface UnlinkedOrder {
  id: string;
  workOrderNumber: number | null;
}

export interface StoredVisitOfJob {
  jobberJobId: string | null;
  status: string;
  /** Jobber's title for the visit, as the sync stored it. */
  title: string | null | undefined;
  jobNumber?: string | number | null;
}

export interface StoredJobLink {
  inspectionId: string;
  workOrderNumber: number;
  jobberJobId: string;
  jobberJobNumber: string | null;
  title: string | null;
}

export function storedJobLinks(
  orders: readonly UnlinkedOrder[],
  visits: readonly StoredVisitOfJob[],
  /** The Jobber jobs a work order already has. */
  taken: ReadonlySet<string>,
): StoredJobLink[] {
  const ordersOf = new Map<number, UnlinkedOrder[]>();
  for (const order of orders) {
    if (typeof order.workOrderNumber !== 'number') continue;
    ordersOf.set(order.workOrderNumber, [...(ordersOf.get(order.workOrderNumber) ?? []), order]);
  }

  // The jobs whose visits end in each number: a job with a repair and a return trip is still one job.
  const jobsOf = new Map<number, Map<string, StoredVisitOfJob>>();
  for (const visit of visits) {
    if (!visit.jobberJobId || visit.status === 'IGNORED') continue;
    const number = workOrderNumberIn(visit.title);
    if (number === null || !ordersOf.has(number)) continue;
    const jobs = jobsOf.get(number) ?? new Map<string, StoredVisitOfJob>();
    if (!jobs.has(visit.jobberJobId)) jobs.set(visit.jobberJobId, visit);
    jobsOf.set(number, jobs);
  }

  const links: StoredJobLink[] = [];
  for (const [number, jobs] of jobsOf) {
    const waiting = ordersOf.get(number)!;
    if (jobs.size !== 1 || waiting.length !== 1) continue;
    const [jobberJobId, visit] = [...jobs][0]!;
    if (taken.has(jobberJobId)) continue;
    links.push({
      inspectionId: waiting[0]!.id,
      workOrderNumber: number,
      jobberJobId,
      jobberJobNumber: visit.jobNumber == null ? null : String(visit.jobNumber),
      title: visit.title ?? null,
    });
  }
  return links;
}
