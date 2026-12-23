import { visitStateOf, type AdminInspection, type WorkOrderJobberSchedule } from '@texasrenters/shared';

import { STATUS_MAP } from '@/components/status-badge';
import { workOrderGaps } from '@/components/schedule/work-order-tag';

import { businessTimeOfDay } from '../clock';
import { csvText, downloadCsv, type CsvCell } from '../csv';
import { formatDate, formatScheduledDate, humanize } from '../format';
import { downloadListPdf, exportFileName, fetchEveryPage, type ListPdfColumn, type ListPdfHeading } from '../list-export/list-export';

/**
 * The Work orders list as a file (2026-12-03, as Properties and Tenants): the
 * search in force, every page of it rather than the twenty on screen, as CSV
 * or PDF. Read and made as every list export is (`list-export`).
 *
 * The list endpoint's Approval and In Jobber columns come from the stored
 * hand-offs and the visits the sync stored, one query per page; nothing asks
 * Jobber or the maintenance app.
 */

/** The filters the page is showing, as the list endpoint takes them. */
export interface WorkOrderExportQuery {
  search?: string;
  /** Only those finished in the maintenance app whose Jobber job nobody completed (2026-12-08). */
  finishedNotInJobber?: boolean;
  /** Only those still to be done with nobody on them (2026-12-18). */
  unassignedOnly?: boolean;
  /** Only those the maintenance app has at this status (2026-12-18). */
  maintenanceStatus?: string;
  /** The order the page is in, so the file reads as the list does. */
  scheduledOrder?: 'asc' | 'desc';
  receivedOrder?: 'asc' | 'desc';
}

export const WORK_ORDERS_TITLE = 'Work orders';

/** Every handed-over work order the search matches, newest first as the list is. */
export const fetchWorkOrdersForExport = (query: WorkOrderExportQuery, signal?: AbortSignal) =>
  fetchEveryPage<AdminInspection>(
    '/api/v1/admin/inspections',
    {
      search: query.search || undefined,
      source: 'WORK_ORDER',
      finishedNotInJobber: query.finishedNotInJobber || undefined,
      unassignedOnly: query.unassignedOnly || undefined,
      maintenanceStatus: query.maintenanceStatus || undefined,
      scheduledOrder: query.scheduledOrder,
      receivedOrder: query.receivedOrder,
    },
    signal,
  );

/** `Work orders 2026-12-03.csv`, the day in Texas. */
export const workOrderExportFileName = (extension: 'csv' | 'pdf', now = new Date()) => exportFileName(WORK_ORDERS_TITLE, extension, now);

/** Whoever is on it now, as the page's Technician column. */
const technician = (row: AdminInspection) => row.assignments?.find((assignment) => assignment.isCurrent)?.technician?.displayName ?? '';

/**
 * A work order that is on nobody's day: still to be started, nobody on it here, and no visit booked for it
 * in Jobber. Every work order is filed on a day as it arrives -- the day the maintenance app gave, else
 * the day it came -- so its status read "Scheduled" and its Scheduled column showed that day, beside
 * "Unassigned" and "Not scheduled" (the office, 2026-12-22: "scheduled but not scheduled lol"; 2026-12-23,
 * with the Unscheduled filter on: "it says scheduled on december 23 yet on unscheduled"). The day is kept
 * as it is stored; this list alone says what it means.
 */
export const workOrderUnscheduled = (row: AdminInspection) =>
  visitStateOf(row) === 'SCHEDULED' && !row.assignments?.some((assignment) => assignment.isCurrent) && !row.jobberSchedule?.scheduled;

/** What the Status badge is given: the visit's state, or "UNSCHEDULED" for one on nobody's day. */
export const workOrderState = (row: AdminInspection) => (workOrderUnscheduled(row) ? 'UNSCHEDULED' : visitStateOf(row));

/**
 * The Scheduled column's day: none for a work order on nobody's day.
 *
 * Booked in Jobber and not yet on anybody's day here, the day is Jobber's (the office, 2026-12-23, of work
 * order 45099, in Jobber for Dec 24 and not on this app's calendar: "it is scheduled in jobber so it means
 * scheduled now"). The day stored here is still only the day it arrived until the sync follows the visit.
 */
export const workOrderScheduledDay = (row: AdminInspection) => {
  if (workOrderUnscheduled(row)) return null;
  const onSomebody = row.assignments?.some((assignment) => assignment.isCurrent);
  if (!onSomebody && row.jobberSchedule?.scheduled && row.jobberSchedule.date) return row.jobberSchedule.date;
  return row.scheduledAt || null;
};

/** The Status column's word: "Scheduled", "Unscheduled", "Complete", "Could not get in". */
export const workOrderStatus = (row: AdminInspection) => {
  const state = workOrderState(row);
  return STATUS_MAP[state]?.label ?? humanize(state);
};

/** "Approved", or what is missing ("Not approved, No estimate"); empty with no hand-off on file. */
export const workOrderApproval = (row: AdminInspection) => {
  if (!row.workOrder) return '';
  const gaps = workOrderGaps(row.workOrder);
  return gaps.length ? gaps.join(', ') : 'Approved';
};

/**
 * The maintenance app's status says somebody has already been (the office,
 * 2026-12-16, with the Work orders list: "maintenance status says done, close
 * or awatiing on payment means tech already visit"): the work is finished
 * there, or its status is closed, done or waiting on payment. Not for a visit
 * cancelled here -- a cancelled work order is closed too, and nobody went.
 */
const VISITED_STATUS = /\bclosed?\b|\bdone\b|waiting\s+on\s+payment/i;
export const techVisited = (row: AdminInspection) =>
  visitStateOf(row) !== 'CANCELLED' &&
  Boolean(row.workOrder?.finished || (row.workOrder?.serviceStatus && VISITED_STATUS.test(row.workOrder.serviceStatus)));

/**
 * The In Jobber column's first word: booked, done, not booked, or no Jobber
 * job at all. A work order Jobber has no visit for that the maintenance app
 * says somebody has been to is "Tech visited", not one waiting to be scheduled.
 */
export const inJobber = (schedule: WorkOrderJobberSchedule | null | undefined, visited = false) =>
  schedule?.scheduled ? (schedule.completed ? 'Done' : 'Scheduled') : visited ? 'Tech visited' : !schedule ? 'No Jobber job' : 'Not scheduled';

/** Its Jobber visit's day and time, as the page shows them: "Dec 3, 2026 · 9:00 AM" or "· Anytime". */
const jobberDay = (schedule: WorkOrderJobberSchedule | null | undefined) => (schedule?.scheduled && schedule.date ? formatScheduledDate(schedule.date) : '');
const jobberTime = (schedule: WorkOrderJobberSchedule | null | undefined) =>
  schedule?.scheduled ? (businessTimeOfDay(schedule.startAt) ?? 'Anytime') : '';

/** "#1234", the number the maintenance app gave it. */
const number = (row: AdminInspection) => (row.workOrderNumber ? `#${row.workOrderNumber}` : '');

/** The CSV's columns: the page's, with the Jobber visit and the estimate in columns of their own. */
const CSV_COLUMNS: Array<{ header: string; value: (row: AdminInspection) => CsvCell }> = [
  { header: 'Work order', value: (row) => row.workOrderNumber ?? null },
  // The page draws an emergency's row red; a file says so in words.
  { header: 'Emergency', value: (row) => (row.workOrder?.emergency ? 'Yes' : '') },
  { header: 'Property', value: (row) => row.propertywareBuilding?.name },
  { header: 'Unit', value: (row) => row.propertywareUnit?.name },
  { header: 'City', value: (row) => row.propertywareBuilding?.city },
  { header: 'Crew', value: (row) => humanize(row.inspectionType) },
  { header: 'Status', value: workOrderStatus },
  { header: 'Approval', value: workOrderApproval },
  { header: 'Estimate', value: (row) => row.workOrder?.estimate ?? null },
  { header: 'In Jobber', value: (row) => inJobber(row.jobberSchedule, techVisited(row)) },
  { header: 'Jobber day', value: (row) => jobberDay(row.jobberSchedule) },
  { header: 'Jobber time', value: (row) => jobberTime(row.jobberSchedule) },
  { header: 'Jobber team', value: (row) => row.jobberSchedule?.team.join(', ') },
  // Blank with no day, as a spreadsheet wants it, not the page's "—".
  { header: 'Scheduled', value: (row) => { const day = workOrderScheduledDay(row); return day ? formatScheduledDate(day) : ''; } },
  { header: 'Technician', value: technician },
  // The day it arrived in Texas: `createdAt` is a moment, not a day.
  { header: 'Received', value: (row) => formatDate(row.createdAt) },
];

export function workOrdersCsv(rows: readonly AdminInspection[]) {
  return csvText(
    CSV_COLUMNS.map((column) => column.header),
    rows.map((row) => CSV_COLUMNS.map((column) => column.value(row))),
  );
}

export function downloadWorkOrdersCsv(rows: readonly AdminInspection[]) {
  downloadCsv(workOrderExportFileName('csv'), workOrdersCsv(rows));
}

/** The PDF's columns: the page's, without the Job button. */
export const WORK_ORDER_PDF_COLUMNS: Array<ListPdfColumn<AdminInspection>> = [
  { label: 'Work order', width: '8%', value: (row) => [number(row), row.workOrder?.emergency ? 'Emergency' : ''].filter(Boolean).join('\n') },
  { label: 'Property', width: '17%', value: (row) => [row.propertywareBuilding?.name ?? '', row.propertywareUnit?.name ? `Unit ${row.propertywareUnit.name}` : ''].filter(Boolean).join('\n') },
  { label: 'Crew', width: '9%', value: (row) => humanize(row.inspectionType) },
  { label: 'Status', width: '9%', value: workOrderStatus },
  {
    label: 'Approval',
    width: '11%',
    value: (row) => {
      const approval = workOrderApproval(row);
      return approval === 'Approved' && row.workOrder?.estimate !== null && row.workOrder?.estimate !== undefined
        ? `Approved · $${row.workOrder.estimate.toFixed(2)}`
        : approval;
    },
  },
  {
    label: 'In Jobber',
    width: '25%',
    value: (row) => {
      const schedule = row.jobberSchedule;
      if (!schedule?.scheduled) return inJobber(schedule, techVisited(row));
      return `${inJobber(schedule)} · ${jobberDay(schedule) || '—'} · ${jobberTime(schedule)}\n${schedule.team.length ? schedule.team.join(', ') : 'Nobody on it yet'}`;
    },
  },
  { label: 'Technician', width: '12%', value: technician },
  { label: 'Received', width: '9%', value: (row) => formatDate(row.createdAt) },
];

/** Saved as `Work orders 2026-12-03.pdf`. */
export const downloadWorkOrdersPdf = (rows: readonly AdminInspection[], heading: ListPdfHeading) =>
  downloadListPdf({ rows, columns: WORK_ORDER_PDF_COLUMNS, heading, noun: { one: 'work order', many: 'work orders' }, rowKey: (row) => row.id });
