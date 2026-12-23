/**
 * How far the package has moved from a quarter's plan since it was built, read
 * before it is published (the office, 2026-12-23: 406 properties in the Group
 * maker, 397 on the Publish button).
 *
 * The Group maker reads the package as it is now; a plan keeps the visits it
 * was built with until it is rebuilt. Between the two, properties join and
 * leave, and nothing on the way to publishing said so.
 */
export interface PlanPublishCheck {
  planId: string;
  /** When the plan last read the tenant report. ISO timestamp. */
  builtAt: string;
  /** Visits publishing would try to book or send to Jobber; none at a property that left. */
  bookable: number;
  /** Properties in the package now with no visit this quarter, as the Coverage tab counts them. */
  joined: number;
  /** Properties out of the package now, and their visits, which publishing leaves alone. */
  left: { properties: number; stopIds: string[] };
  /** Visits at a property still in the package, written for a lease there that has ended. */
  previousLease: number;
}
