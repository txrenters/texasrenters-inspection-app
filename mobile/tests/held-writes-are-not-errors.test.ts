import { QueryClient } from '@tanstack/react-query';

import { QueuedOfflineError } from '../src/repositories/api/offline-writes';
import { ApiConnectionError } from '../src/storage/offline-record-cache';

/**
 * A write kept on the phone is not an error (the office's Error log,
 * 2026-11-25 to 12-04).
 *
 * A held write ends its mutation by throwing `QueuedOfflineError`, and each
 * mutation's own `onError` keeps what was drawn. The cache-wide handler sees it
 * too, and filed it: 22 phone reports were "Saved on this device. It is
 * submitted as soon as its video finishes uploading." and "...has not taken it
 * yet -- it will keep trying." -- work that was safe, in the list next to work
 * that was not.
 */

const mockReportError = jest.fn().mockResolvedValue(undefined);
jest.mock('../src/lib/error-log', () => ({ reportError: (...args: unknown[]) => mockReportError(...args) }));
// The provider's screen-side imports, which a handler test has no use for.
jest.mock('../src/realtime/TechnicianRealtimeProvider', () => ({ TechnicianRealtimeProvider: () => null }));
jest.mock('../src/realtime/InspectionReminderSync', () => ({ InspectionReminderSync: () => null }));
jest.mock('../src/features/state-consistency', () => ({ reconcileMobileState: (_old: unknown, next: unknown) => next }));
jest.mock('../src/features/queries', () => ({ queryKeys: { currentUser: ['current-user'] } }));
jest.mock('../src/repositories', () => ({ repositories: { auth: { signOut: jest.fn().mockResolvedValue(undefined) } } }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { handleQueryError } = require('../src/providers/TexasRentersProviders') as typeof import('../src/providers/TexasRentersProviders');

describe('what a failed query or mutation files in the Error log', () => {
  const client = new QueryClient();

  beforeEach(() => mockReportError.mockClear());

  it.each(['offline', 'server', 'upload'] as const)('files nothing for a write held on the phone (%s)', (reason) => {
    handleQueryError(client, new QueuedOfflineError(reason), 'mutation');
    expect(mockReportError).not.toHaveBeenCalled();
  });

  it('still files a refusal', () => {
    const refused = new Error('An area with this name already exists on that floor.');
    handleQueryError(client, refused, 'mutation');
    expect(mockReportError).toHaveBeenCalledWith(refused, { source: 'mutation' });
  });

  it('still files a server that could not be reached for a read', () => {
    const unreachable = new ApiConnectionError('TexasRenters API request failed (502).', 'unavailable');
    handleQueryError(client, unreachable, 'query');
    expect(mockReportError).toHaveBeenCalledWith(unreachable, { source: 'query' });
  });
});
