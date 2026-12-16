import {
  completedWithNothingFromApp,
  isWorkedVisit,
  VISIT_SERVICE_LABEL,
  visitStateOf,
  type ReportableVisitService,
  type VisitOpenWork,
} from '@texasrenters/shared';

import { typeTitle } from './inspection-type-tone';

/**
 * Whether a job's page leads with its review.
 *
 * Reviewing the rooms is what the page is for once a technician has walked them,
 * so that is when the figures show and Areas comes first. Before then there is
 * nothing to review and the visit is what matters: who, when and what to do. A
 * job nobody got into was submitted but has nothing in it, so it stays with its
 * visit, whose alert says why. So does one Jobber closed with nothing from the
 * app (2026-12-02): there are no rooms to review.
 */
export const reviewComesFirst = (inspection: {
  status: string;
  completionBlockedReason?: string | null;
  openWork?: VisitOpenWork | null;
}) => isWorkedVisit(visitStateOf(inspection)) && !completedWithNothingFromApp(inspection);

/**
 * What a move-in or move-out Jobber closed with nothing from the app means,
 * for the office (`completedWithNothingFromApp`): the list's tooltip and the
 * inspection page's alert. Said of the moment Jobber closed it, so it stays
 * true if a photo the phone was holding arrives afterwards.
 */
export const NOTHING_FROM_APP_WORDS =
  'Jobber closed this visit before the app had started it or sent a single video or photo, so there was no report behind it. Check with the technician: the walk may still be on their phone, or the visit may need walking again.';

/**
 * What a partially complete visit still owes, in words: "Flea treatment still
 * to do", "Pest control and occupied inspection still to do". Empty when it
 * owes nothing.
 */
export function openWorkWords(work: VisitOpenWork | null | undefined): string {
  if (!work) return '';
  const jobs = [
    ...work.services.map((service) => VISIT_SERVICE_LABEL[service as ReportableVisitService] ?? service),
    ...work.inspections.map((type) => `${typeTitle(type)} inspection`),
  ].map((job, index) => (index === 0 || job.startsWith('HVAC') ? job : job.charAt(0).toLowerCase() + job.slice(1)));
  if (!jobs.length) return '';
  const listed = jobs.length > 1 ? `${jobs.slice(0, -1).join(', ')} and ${jobs.at(-1)}` : jobs[0];
  return `${listed} still to do`;
}

/**
 * Whether the visit's title and Details can be changed from here: one Jobber
 * has, when edits reach it, or one booked here and not sent yet.
 */
export const visitCanBeEdited = (inspection: {
  scheduledInJobber?: boolean;
  jobberEditsPushed?: boolean;
  jobberBooking?: { status: string } | null;
}) =>
  inspection.scheduledInJobber
    ? Boolean(inspection.jobberEditsPushed)
    : inspection.jobberBooking?.status === 'PENDING' || inspection.jobberBooking?.status === 'FAILED';

/**
 * Whether the pencil beside the visit's instructions can change them (the
 * office, 2026-12-17: "the instruction should be editable ... just like
 * others"): at any stage but cancelled, as the server takes them. A visit
 * Jobber has, only when edits reach Jobber, or the sync puts Jobber's back. The
 * second job on one Jobber visit never: its instructions follow the first's.
 */
export const instructionsCanBeEdited = (inspection: {
  status: string;
  scheduledInJobber?: boolean;
  jobberEditsPushed?: boolean;
  jobberCompanionOf?: unknown;
}) =>
  inspection.status !== 'CANCELLED' &&
  !inspection.jobberCompanionOf &&
  (inspection.scheduledInJobber ? Boolean(inspection.jobberEditsPushed) : true);
