/**
 * @vitest-environment node
 *
 * Paging, naming and the PDF's layout are `list-export`'s and tested there;
 * these are the Work orders list's own columns and words.
 */
import { renderToBuffer } from '@react-pdf/renderer';
import type { AdminInspection } from '@texasrenters/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({
  api,
  queryString: (input: Record<string, string | number | boolean | undefined>) => {
    const params = new URLSearchParams();
    Object.entries(input).forEach(([key, value]) => {
      if (value !== undefined && value !== '') params.set(key, String(value));
    });
    return params.toString() ? `?${params.toString()}` : '';
  },
}));

import { ListDocument } from '../list-export/list-document';
import {
  WORK_ORDER_PDF_COLUMNS,
  fetchWorkOrdersForExport,
  inJobber,
  workOrderApproval,
  workOrderExportFileName,
  workOrdersCsv,
  workOrderStatus,
  workOrderScheduledDay,
  workOrderUnscheduled,
} from './work-order-export';
import { formatScheduledDate } from '@/lib/format';

/** A handed-over work order. Every number, name and address invented. */
const workOrder = (over: Record<string, unknown> = {}) =>
  ({
    id: 'inspection-1',
    status: 'SCHEDULED',
    completionBlockedReason: null,
    inspectionType: 'MAINTENANCE',
    workOrderNumber: 44781,
    priority: 'STANDARD',
    scheduledAt: '2026-11-20T00:00:00.000Z',
    // 02:30 UTC on the 20th is the evening of the 19th in Texas.
    createdAt: '2026-11-20T02:30:00.000Z',
    propertywareBuilding: { id: 'b-1', name: '123 Demo St.', addressLine1: '123 Demo Street', city: 'Houston', state: 'TX' },
    propertywareUnit: null,
    assignments: [{ isCurrent: true, technician: { id: 'tech-1', displayName: 'Pat Example' } }],
    workOrder: { approved: true, estimate: 350, emergency: false },
    jobberSchedule: { scheduled: true, date: '2026-11-21', startAt: '2026-11-21T15:00:00.000Z', team: ['Pat Example', 'Sam Sample'], completed: false },
    ...over,
  }) as unknown as AdminInspection;

/** Every page's text, as a reader of the PDF would see it. */
async function pageTexts(pdf: Buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await getDocument({ data: new Uint8Array(pdf) }).promise;
  const pages: string[] = [];
  for (let number = 1; number <= document.numPages; number += 1) {
    const content = await (await document.getPage(number)).getTextContent();
    pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
  }
  return pages;
}

beforeEach(() => api.mockReset());

describe('reading the list', () => {
  it('asks for the handed-over work orders and the search, nothing else', async () => {
    api.mockResolvedValueOnce({ items: [workOrder()], total: 1, page: 1, pageSize: 100, totalPages: 1 });
    await fetchWorkOrdersForExport({ search: '44781' });
    expect(api.mock.calls[0]![0]).toBe('/api/v1/admin/inspections?search=44781&source=WORK_ORDER&page=1&pageSize=100');
  });

  it('leaves the search out when there is none', async () => {
    api.mockResolvedValueOnce({ items: [workOrder()], total: 1, page: 1, pageSize: 100, totalPages: 1 });
    await fetchWorkOrdersForExport({ search: '' });
    expect(api.mock.calls[0]![0]).toBe('/api/v1/admin/inspections?source=WORK_ORDER&page=1&pageSize=100');
  });
});

describe('the words', () => {
  it('says where the approval stands, as the page does', () => {
    expect(workOrderApproval(workOrder())).toBe('Approved');
    expect(workOrderApproval(workOrder({ workOrder: { approved: false, estimate: null, emergency: false } }))).toBe('Not approved, No estimate');
    expect(workOrderApproval(workOrder({ workOrder: null }))).toBe('');
  });

  it('says whether its Jobber job is booked, done, not booked, or absent', () => {
    expect(inJobber({ scheduled: true, date: '2026-11-21', startAt: null, team: [], completed: false })).toBe('Scheduled');
    expect(inJobber({ scheduled: true, date: '2026-11-21', startAt: null, team: [], completed: true })).toBe('Done');
    expect(inJobber({ scheduled: false, date: null, startAt: null, team: [], completed: false })).toBe('Not scheduled');
    expect(inJobber(null)).toBe('No Jobber job');
  });

  it('says the status in the badge’s words', () => {
    expect(workOrderStatus(workOrder())).toBe('Scheduled');
    expect(workOrderStatus(workOrder({ status: 'COMPLETED' }))).toBe('Complete');
    expect(workOrderStatus(workOrder({ status: 'CANCELLED' }))).toBe('Cancelled');
  });
});

// The office, 2026-12-23, with the Unscheduled filter on: "it says scheduled on december 23 yet on unscheduled".
describe("a work order on nobody's day", () => {
  const waiting = () => workOrder({ assignments: [], jobberSchedule: { scheduled: false, date: null, startAt: null, team: [], completed: false } });

  it('is Unscheduled, with no day: nobody is on it and Jobber has no visit for it', () => {
    expect(workOrderUnscheduled(waiting())).toBe(true);
    expect(workOrderStatus(waiting())).toBe('Unscheduled');
    expect(workOrderScheduledDay(waiting())).toBeNull();
    expect(workOrderUnscheduled(workOrder({ assignments: [], jobberSchedule: null }))).toBe(true);
  });

  it('is Scheduled, on its day, once somebody is on it here or Jobber has a visit booked', () => {
    const assigned = workOrder({ jobberSchedule: null });
    const booked = workOrder({ assignments: [] });
    for (const row of [assigned, booked, workOrder()]) {
      expect(workOrderUnscheduled(row)).toBe(false);
      expect(workOrderStatus(row)).toBe('Scheduled');
    }
    expect(workOrderScheduledDay(assigned)).toBe(assigned.scheduledAt);
    expect(workOrderScheduledDay(workOrder())).toBe(workOrder().scheduledAt);
  });

  // Work order 45099, 2026-12-23: in Jobber for the 24th, filed here on the day it arrived, nobody on it here yet.
  it("is Scheduled on Jobber's day while only Jobber has it", () => {
    const booked = workOrder({ assignments: [] });
    expect(workOrderStatus(booked)).toBe('Scheduled');
    expect(workOrderScheduledDay(booked)).toBe('2026-11-21');
  });

  it('leaves the Scheduled cell of the file empty, and says Unscheduled in it', () => {
    const [header, cells] = workOrdersCsv([waiting()]).split('\r\n');
    expect(header).toContain('Scheduled');
    expect(cells).toContain('Unscheduled');
    expect(cells).not.toContain(formatScheduledDate(waiting().scheduledAt));
  });
});

describe('the CSV', () => {
  it('prints the page’s columns, with the Jobber visit and the estimate in their own', () => {
    const [header, row] = workOrdersCsv([workOrder()]).split('\r\n');
    expect(header).toBe(
      'Work order,Emergency,Property,Unit,City,Crew,Status,Approval,Estimate,In Jobber,Jobber day,Jobber time,Jobber team,Scheduled,Technician,Received',
    );
    expect(row).toMatch(
      /^44781,,123 Demo St\.,,Houston,Maintenance,Scheduled,Approved,350,Scheduled,"Nov 21, 2026",9:00\sAM,"Pat Example, Sam Sample","Nov 20, 2026",Pat Example,"Nov 19, 2026"$/,
    );
  });

  it('says an emergency in words, and the unit', () => {
    const [, row] = workOrdersCsv([workOrder({ workOrder: { approved: true, estimate: null, emergency: true }, propertywareUnit: { id: 'u', name: 'B' } })]).split('\r\n');
    expect(row!.startsWith('44781,Yes,123 Demo St.,B,')).toBe(true);
  });

  it('leaves the Jobber visit blank when nothing is booked, and says Anytime when it has no time', () => {
    const [, unbooked] = workOrdersCsv([workOrder({ jobberSchedule: { scheduled: false, date: null, startAt: null, team: [], completed: false } })]).split('\r\n');
    expect(unbooked).toContain(',Not scheduled,,,,');
    const [, anytime] = workOrdersCsv([workOrder({ jobberSchedule: { scheduled: true, date: '2026-11-21', startAt: null, team: [], completed: false } })]).split('\r\n');
    expect(anytime).toContain(',Scheduled,"Nov 21, 2026",Anytime,,');
  });

  it('leaves the Scheduled day blank, not the page’s dash, when it has none', () => {
    const [, row] = workOrdersCsv([workOrder({ scheduledAt: null })]).split('\r\n');
    expect(row).toMatch(/,"Pat Example, Sam Sample",,Pat Example,"Nov 19, 2026"$/);
    expect(row).not.toContain('—');
  });

  it('names nobody when nobody is on it', () => {
    const [, row] = workOrdersCsv([workOrder({ assignments: [] })]).split('\r\n');
    expect(row).toMatch(/,"Nov 21, 2026",,"Nov 19, 2026"$/);
  });
});

it('names the file for the day in Texas', () => {
  expect(workOrderExportFileName('csv', new Date('2026-12-04T03:00:00.000Z'))).toBe('Work orders 2026-12-03.csv');
});

it('prints the PDF with the emergency, the approval and the Jobber visit in words', async () => {
  const widths = WORK_ORDER_PDF_COLUMNS.reduce((sum, column) => sum + Number.parseFloat(column.width), 0);
  expect(widths).toBe(100);

  const rows = [
    workOrder(),
    workOrder({ id: 'wo-2', workOrderNumber: 44782, workOrder: { approved: false, estimate: null, emergency: true }, jobberSchedule: null }),
  ];
  const heading = { title: 'Work orders', filters: [], printedAt: new Date('2026-12-03T16:42:00.000Z') };
  const pdf = await renderToBuffer(
    <ListDocument columns={WORK_ORDER_PDF_COLUMNS} heading={heading} noun={{ one: 'work order', many: 'work orders' }} rowKey={(row) => row.id} rows={rows} />,
  );
  const text = (await pageTexts(pdf)).join(' ');
  expect(text).toContain('2 work orders · Printed 12/03/2026, 10:42 AM');
  expect(text).toContain('#44781');
  expect(text).toContain('Approved · $350.00');
  expect(text).toContain('Scheduled · Nov 21, 2026 · 9:00');
  expect(text).toContain('Pat Example, Sam Sample');
  expect(text).toContain('#44782');
  expect(text).toContain('Emergency');
  expect(text).toContain('Not approved, No estimate');
  expect(text).toContain('No Jobber job');
});
