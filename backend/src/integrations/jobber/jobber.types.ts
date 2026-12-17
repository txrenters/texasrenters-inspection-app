export interface JobberConfig {
  clientId: string | undefined;
  clientSecret: string | undefined;
  apiVersion: string;
  graphqlUrl: string;
  authorizeUrl: string;
  tokenUrl: string;
  redirectUri: string | undefined;
  requestTimeoutMs: number;
  maxRetries: number;
  syncEnabled: boolean;
  /** The read-only copy of every Jobber record (2026-11-24). Off unless "true". */
  mirrorEnabled: boolean;
  schedulerOrganizationId: string | undefined;
  incrementalSyncCron: string | undefined;
  /** How far either side of today the sync reads. A window, not a cursor: a
   * visit moved from next week to next month must be seen at both ends. */
  syncLookbackDays: number;
  syncHorizonDays: number;
  /** Whether a finished report's share link is attached to the Jobber job. */
  pushReportLink: boolean;
  /** Whether the technician's services report is posted to the Jobber job. */
  pushServicesNote: boolean;
  /** Whether the console may book an occupied inspection's visit in Jobber. */
  bookingEnabled: boolean;
  /** Whether a published quarter plan books its visits in Jobber. */
  tbpBookingEnabled: boolean;
  /** Whether console edits to a Jobber visit -- day, technician, Details, cancellation -- are pushed to Jobber. */
  pushEditsEnabled: boolean;
  /**
   * Whether the Schedule's buttons that send to Jobber -- our time or
   * technician, a cancellation, a completion -- are on. Separate from
   * `pushEditsEnabled`, which the rest of the console already relies on.
   */
  dayActionsEnabled: boolean;
  /**
   * JOBBER_SCHEDULE_EDITS: whether the Schedule's visit windows change
   * anything. `test` keeps a change here and never sends it; `live` sends
   * each change made while live.
   */
  scheduleEdits: 'off' | 'test' | 'live';
  /**
   * JOBBER_SCHEDULE_EDITS_LIVE_ONLY: the people a first live test is for, by
   * Jobber user id or by email. While it names anybody, `live` sends a change
   * only for a visit that is theirs alone; every other visit is refused, and
   * is changed in Jobber as before. Empty: `live` is for everyone.
   */
  scheduleEditsLiveOnly: string[];
  /**
   * Whether the console may make an invoice or record a payment. Off until the
   * console sends them to Jobber: before that, either would exist here only.
   */
  invoiceWritesEnabled: boolean;
  /**
   * Whether a home Jobber does not have is made there -- a client and its
   * property -- when a job or request is sent for it (2026-12-17). Off unless
   * exactly "true"; it only ever acts under the Schedule's own switches.
   */
  clientCreateEnabled: boolean;
}

export interface JobberTokenResponse {
  access_token: string;
  refresh_token?: string;
  token_type: string;
  expires_in: number;
}

export interface JobberAccessToken {
  accessToken: string;
  expiresAt: Date;
}
