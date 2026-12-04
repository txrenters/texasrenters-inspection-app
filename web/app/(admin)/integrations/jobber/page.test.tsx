import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import JobberIntegrationPage from './page';

/**
 * Renders the page against a CONNECTED account.
 *
 * That is the state the Reconnect button and its explanatory line appear in,
 * and the state the page was throwing a client-side exception in on the beta
 * stack. A page this full of conditional branches deserves at least one test
 * that actually mounts it.
 */
const hooks = vi.hoisted(() => ({
  useJobberConnection: vi.fn(),
  useJobberQueue: vi.fn(),
  useJobberVisitImports: vi.fn(),
  useJobberAssignees: vi.fn(),
  useJobberMismatches: vi.fn(),
  useJobberMutations: vi.fn(),
  useLeases: vi.fn(),
  usePropertyOptions: vi.fn(),
  useUnits: vi.fn(),
}));

vi.mock('@/lib/queries', () => hooks);
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: () => true }) }));
vi.mock('@/lib/url-state', () => ({ useUrlState: () => [{ tab: 'queue' }, vi.fn()] }));

const idle = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false, isSuccess: false, data: undefined };

function connected(status = 'CONNECTED') {
  hooks.useJobberConnection.mockReturnValue({
    isLoading: false,
    isError: false,
    data: {
      status,
      jobberAccountName: 'Texas Home Maintenance Pros',
      apiVersion: '2025-01-20',
      connectedAt: '2026-09-01T13:25:48.000Z',
      lastSyncCompletedAt: '2026-09-01T14:31:56.000Z',
      lastSyncVisitCount: 212,
      syncInProgress: false,
      schedule: { enabled: true, cron: '*/5 * * * *', nextRunAt: null, running: false },
    },
  });
  hooks.useJobberQueue.mockReturnValue({ isLoading: false, data: [] });
  hooks.useJobberVisitImports.mockReturnValue({ isLoading: false, data: [] });
  hooks.useJobberAssignees.mockReturnValue({ isLoading: false, data: [] });
  hooks.useJobberMismatches.mockReturnValue({ isLoading: false, data: { check: null } });
  hooks.useJobberMutations.mockReturnValue({
    authorize: idle,
    disconnect: idle,
    sync: idle,
    link: idle,
    ignore: idle,
    checkMismatches: { ...idle, error: null },
  });
  hooks.useLeases.mockReturnValue({ data: undefined });
  hooks.usePropertyOptions.mockReturnValue({ data: undefined });
  hooks.useUnits.mockReturnValue({ data: undefined });
}

describe('Jobber integration page', () => {
  it('renders a connected account without throwing', () => {
    connected();
    render(<JobberIntegrationPage />);
    expect(screen.getByText('Texas Home Maintenance Pros')).toBeTruthy();
  });

  it('offers Reconnect while connected, not only Connect while disconnected', () => {
    // Widening the app's scopes in Jobber invalidates its refresh token, so a
    // healthy-looking connection needs re-consent. Without this the only route
    // was Disconnect then Connect.
    connected();
    render(<JobberIntegrationPage />);
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy();
  });

  it('explains why Reconnect exists, since it reads as a fix for something broken', () => {
    connected();
    render(<JobberIntegrationPage />);
    expect(screen.getByText(/scope change invalidates the stored credentials/)).toBeTruthy();
  });

  it('reports that background syncing is alive, which "Connected" does not', () => {
    // The two are independent: the scheduler is off unless three environment
    // variables agree, so a healthy connection can be importing nothing.
    connected();
    render(<JobberIntegrationPage />);
    expect(screen.getByText(/Background sync is running every 5 minutes/)).toBeTruthy();
  });

  it('reads the visit count the worker recorded', () => {
    // `describeConnection` selects columns explicitly and had never selected any
    // of the lastSync ones, so this read "Visits last read 0" against a
    // connection that had just read 223.
    connected();
    render(<JobberIntegrationPage />);
    expect(screen.getByText('212')).toBeTruthy();
  });

  it('asks before disconnecting, and says what disconnecting does', () => {
    // One ghost click used to remove the app from the Jobber account
    // (console-development); getting it back needs a Jobber administrator.
    connected();
    const disconnect = { ...idle, mutate: vi.fn() };
    hooks.useJobberMutations.mockReturnValue({
      authorize: idle,
      disconnect,
      sync: idle,
      link: idle,
      ignore: idle,
      checkMismatches: { ...idle, error: null },
    });
    render(<JobberIntegrationPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(disconnect.mutate).not.toHaveBeenCalled();

    const dialog = screen.getByRole('alertdialog', { name: 'Disconnect Jobber?' });
    expect(within(dialog).getByText(/until a Jobber administrator connects it again/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    expect(disconnect.mutate).toHaveBeenCalledTimes(1);
  });

  it('says a tab could not be loaded instead of drawing an empty table', () => {
    connected();
    hooks.useJobberQueue.mockReturnValue({
      isLoading: false,
      isError: true,
      error: new Error('The queue could not be read.'),
      data: undefined,
      refetch: vi.fn(),
    });
    render(<JobberIntegrationPage />);
    expect(screen.getByText('This data could not be loaded')).toBeTruthy();
    expect(screen.getByText('The queue could not be read.')).toBeTruthy();
  });

  it('shows Connect and no Reconnect while disconnected', () => {
    connected('DISCONNECTED');
    render(<JobberIntegrationPage />);
    expect(screen.getByRole('button', { name: 'Connect Jobber' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
  });
});
