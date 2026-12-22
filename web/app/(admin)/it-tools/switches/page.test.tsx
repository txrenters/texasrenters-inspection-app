import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ItSwitchesPage from './page';

/**
 * IT tools > Switches (the office, 2026-12-22: "can we have toggle button on
 * for switching on ... put it in it tools"): each switch as the server has it,
 * and a turn sent as it is made.
 */
const hooks = vi.hoisted(() => ({ useItSwitches: vi.fn(), useSetItSwitch: vi.fn() }));
vi.mock('@/lib/it-switches', () => hooks);

const mutate = vi.fn();

beforeEach(() => {
  mutate.mockReset();
  hooks.useSetItSwitch.mockReturnValue({ mutate, isPending: false, isError: false, error: null });
  hooks.useItSwitches.mockReturnValue({ isLoading: false, isError: false, data: { appVisitScheduleLater: false } });
});

describe('IT tools > Switches', () => {
  it('shows Schedule later for app-only visits as off, and turns it on with one click', () => {
    render(<ItSwitchesPage />);
    const toggle = screen.getByRole('switch', { name: 'Schedule later on visits only this app has' });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(mutate).toHaveBeenCalledWith({ key: 'appVisitScheduleLater', on: true });
  });

  it('shows a switch that is on, and turns it off', () => {
    hooks.useItSwitches.mockReturnValue({ isLoading: false, isError: false, data: { appVisitScheduleLater: true } });
    render(<ItSwitchesPage />);
    const toggle = screen.getByRole('switch', { name: 'Schedule later on visits only this app has' });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(mutate).toHaveBeenCalledWith({ key: 'appVisitScheduleLater', on: false });
  });

  it('says so when a turn could not be saved', () => {
    hooks.useSetItSwitch.mockReturnValue({ mutate, isPending: false, isError: true, error: new Error('You do not have permission.') });
    render(<ItSwitchesPage />);
    expect(screen.getByRole('alert')).toHaveTextContent('You do not have permission.');
  });
});
