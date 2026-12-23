import { storedJobLinks } from '../src/work-orders/work-order-stored-job';

/**
 * A work order's Jobber job, from the visits the sync stored (2026-12-23: work orders 45018 and 44932 under
 * "No Jobber job" with their jobs done in Jobber). Places and numbers invented.
 */
const visit = (jobberJobId: string | null, title: string | null, over: Record<string, unknown> = {}) => ({
  jobberJobId,
  status: 'SKIPPED_COMPLETE',
  title,
  jobNumber: 9001,
  ...over,
});
const order = (id: string, workOrderNumber: number | null) => ({ id, workOrderNumber });
const NOBODY = new Set<string>();

describe("a work order's Jobber job, from the visits the sync stored", () => {
  it('is the job of the visit whose title ends in its number', () => {
    expect(storedJobLinks([order('wo-1', 40001)], [visit('job-1', '18 Lantern Row - Zone 1 - HVAC - #40001')], NOBODY)).toEqual([
      {
        inspectionId: 'wo-1',
        workOrderNumber: 40001,
        jobberJobId: 'job-1',
        jobberJobNumber: '9001',
        title: '18 Lantern Row - Zone 1 - HVAC - #40001',
      },
    ]);
  });

  it('is one job, however many visits of it are stored: a repair and a return trip', () => {
    const visits = [visit('job-1', '18 Lantern Row - HVAC - #40001'), visit('job-1', '18 Lantern Row - HVAC - #40001')];
    expect(storedJobLinks([order('wo-1', 40001)], visits, NOBODY).map((link) => link.jobberJobId)).toEqual(['job-1']);
  });

  it('is nobody\'s to guess when two jobs end in the number, or two open work orders carry it', () => {
    const two = [visit('job-1', 'A - #40001'), visit('job-2', 'B - #40001')];
    expect(storedJobLinks([order('wo-1', 40001)], two, NOBODY)).toEqual([]);
    expect(storedJobLinks([order('wo-1', 40001), order('wo-2', 40001)], [visit('job-1', 'A - #40001')], NOBODY)).toEqual([]);
  });

  it('is not a job another work order already has', () => {
    expect(storedJobLinks([order('wo-1', 40001)], [visit('job-1', 'A - #40001')], new Set(['job-1']))).toEqual([]);
  });

  it('reads no visit deleted in Jobber, none with no job, and no title that only mentions a number', () => {
    const visits = [
      visit('job-1', 'A - #40001', { status: 'IGNORED' }),
      visit(null, 'B - #40001'),
      visit('job-3', 'WO #40001 follow-up at 18 Lantern Row'),
      visit('job-4', null),
    ];
    expect(storedJobLinks([order('wo-1', 40001), order('wo-2', null)], visits, NOBODY)).toEqual([]);
  });

  it('reads a title that ends in the number with no "#", as job 21795 did for work order 45099', () => {
    const links = storedJobLinks([order('wo-1', 40001)], [visit('job-1', '18 Lantern Row - Zone 1 - General Maintenance - 40001')], NOBODY);
    expect(links.map((link) => link.jobberJobId)).toEqual(['job-1']);
    // Not a job whose title ends in another number that only ends the same way.
    expect(storedJobLinks([order('wo-1', 40001)], [visit('job-2', 'A - #140001')], NOBODY)).toEqual([]);
  });

  it('links each of several work orders to its own job in one pass', () => {
    const links = storedJobLinks(
      [order('wo-1', 40001), order('wo-2', 40002), order('wo-3', 40003)],
      [visit('job-1', 'A - #40001'), visit('job-2', 'B - #40002', { jobNumber: null })],
      NOBODY,
    );
    expect(links.map((link) => [link.inspectionId, link.jobberJobId, link.jobberJobNumber])).toEqual([
      ['wo-1', 'job-1', '9001'],
      ['wo-2', 'job-2', null],
    ]);
  });
});
