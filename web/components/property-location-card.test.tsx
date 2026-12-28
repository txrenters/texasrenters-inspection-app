import type { AdminPropertyLocation } from '@texasrenters/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PropertyLocationCard } from './property-location-card';

/**
 * Giving a property a place on the map by hand (2026-12-28), for one whose
 * address nothing can find. Everything invented.
 */

const mutations = vi.hoisted(() => ({ setPropertyGeofence: { mutate: vi.fn(), isPending: false } }));
const locations = vi.hoisted(() => ({ value: { data: [] as unknown[], isLoading: false }, asked: 0 }));
vi.mock('@/lib/queries', () => ({
  useAdminMutations: () => mutations,
  usePropertyLocations: () => {
    locations.asked += 1;
    return locations.value;
  },
}));

const permissions = vi.hoisted(() => ({ granted: new Set(['properties:manage']) }));
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: (key: string) => permissions.granted.has(key) }) }));

/** The map itself has its own test; here, what it is given and what a click on it does. */
const map = vi.hoisted(() => ({ props: null as null | Record<string, unknown>, mounts: 0 }));
vi.mock('./property-location-map', async () => {
  const { useEffect } = await import('react');
  return {
    PropertyLocationMap: (props: Record<string, unknown>) => {
      map.props = props;
      useEffect(() => {
        map.mounts += 1;
      }, []);
      return <div data-testid="map" />;
    },
  };
});

const PROPERTY = {
  id: 'building-1',
  name: '100 Example Way',
  addressLine1: '100 Example Way',
  addressLine2: null,
  city: 'Testville',
  state: 'TX',
  postalCode: '77044',
  sourceSystem: 'propertyware',
};
const STANDARD = { enterRadiusMeters: 30, exitRadiusMeters: 40, centreMoved: false, set: false };
const NOWHERE: AdminPropertyLocation = { at: null, fromAddress: null, approximate: false };
const AT = { latitude: 29.875, longitude: -95.183 };
const FOUND = { latitude: 29.8, longitude: -95.2 };

function mount(location: AdminPropertyLocation = NOWHERE, geofence = STANDARD, over: Partial<typeof PROPERTY> = {}) {
  return render(<PropertyLocationCard geofence={geofence} location={location} property={{ ...PROPERTY, ...over }} />);
}

const open = async (name: RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }));
  const dialog = screen.getByRole('dialog');
  // The map is its own chunk, asked for once the dialog is open.
  await within(dialog).findByTestId('map');
  return dialog;
};
const type = (value: string) => fireEvent.change(screen.getByLabelText('Latitude and longitude'), { target: { value } });
const save = () => screen.getByRole('button', { name: 'Save the position' });
const sent = () => mutations.setPropertyGeofence.mutate.mock.calls.at(-1)![0];
const answer = () => mutations.setPropertyGeofence.mutate.mock.calls.at(-1)![1];

beforeEach(() => {
  vi.clearAllMocks();
  mutations.setPropertyGeofence.isPending = false;
  permissions.granted = new Set(['properties:manage']);
  locations.value = { data: [], isLoading: false };
  locations.asked = 0;
  map.props = null;
  map.mounts = 0;
});

describe('what it says', () => {
  it('says a property with no position is not on the map, and what that costs it', () => {
    mount();

    expect(screen.getByText(/Not on the map: its address has not been found/)).toBeInTheDocument();
    expect(screen.getByText(/gives its visits no day/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set the position' })).toBeInTheDocument();
  });

  it('says where an address was found, and offers to correct it', () => {
    mount({ at: FOUND, fromAddress: FOUND, approximate: false });

    expect(screen.getByText('29.800000, -95.200000')).toBeInTheDocument();
    expect(screen.getByText('Where its address was found.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Correct the position' })).toBeInTheDocument();
    // Nothing of the office's to take away.
    expect(screen.queryByRole('button', { name: /Go back|Take it off/ })).toBeNull();
  });

  it('says when that is only the middle of a ZIP code', () => {
    mount({ at: FOUND, fromAddress: FOUND, approximate: true });

    expect(screen.getByText(/Only the middle of its ZIP code/)).toBeInTheDocument();
  });

  it('says when the office set it', () => {
    mount({ at: AT, fromAddress: null, approximate: false }, { ...STANDARD, centreMoved: true });

    expect(screen.getByText('Set by the office: its address has not been found.')).toBeInTheDocument();
  });
});

describe('who may change it', () => {
  it('shows the position and offers nothing to somebody who may only read', () => {
    permissions.granted = new Set(['properties:read']);
    mount({ at: AT, fromAddress: null, approximate: false }, { ...STANDARD, centreMoved: true });

    expect(screen.getByText('29.875000, -95.183000')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('setting it', () => {
  /** One billed map load each time somebody opens this, and none for reading the page. */
  it('loads no map until it is asked for one, and one however much is changed', async () => {
    mount();
    expect(map.mounts).toBe(0);
    expect(locations.asked).toBe(0);

    await open(/Set the position/);
    type('29.875, -95.183');
    act(() => (map.props!.onPlace as (place: typeof AT) => void)({ latitude: 29.8751, longitude: -95.1831 }));
    type('29.8752, -95.1832');

    expect(map.mounts).toBe(1);
  });

  it('saves the two numbers, pasted, with the property’s own distances', async () => {
    mount(NOWHERE, { ...STANDARD, enterRadiusMeters: 90, exitRadiusMeters: 120, set: true });
    await open(/Set the position/);
    expect(save()).toBeDisabled();

    type('29.8750, -95.1830');
    expect(map.props!.pin).toEqual(AT);
    fireEvent.click(save());

    expect(sent()).toEqual({
      propertyId: 'building-1',
      enterRadiusMeters: 90,
      exitRadiusMeters: 120,
      latitude: 29.875,
      longitude: -95.183,
    });
  });

  it('writes a click on the map into the same field, and saves that', async () => {
    mount();
    await open(/Set the position/);

    act(() => (map.props!.onPlace as (place: typeof AT) => void)({ latitude: 29.87512345678, longitude: -95.18312345678 }));

    expect(screen.getByLabelText('Latitude and longitude')).toHaveValue('29.875123, -95.183123');
    fireEvent.click(save());
    expect(sent()).toMatchObject({ latitude: 29.875123, longitude: -95.183123 });
  });

  it('closes and says it is saved once the server has it, and not before', async () => {
    mount();
    await open(/Set the position/);
    type('29.8750, -95.1830');
    fireEvent.click(save());
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    act(() => answer().onSuccess());

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(/Saved\. .*the next build can route it/);
  });

  it('stays open with what was typed when the server refuses it, and says why', async () => {
    mount();
    await open(/Set the position/);
    type('29.8750, -95.1830');
    fireEvent.click(save());

    act(() => answer().onError(new Error('That property was not found.')));

    expect(screen.getByRole('alert')).toHaveTextContent('That property was not found.');
    expect(screen.getByLabelText('Latitude and longitude')).toHaveValue('29.8750, -95.1830');
  });

  it.each([
    ['29.8750', /at least four decimals/],
    ['29.8750, 95.1830', /minus sign/],
    ['-95.1830, 29.8750', /wrong way round/],
    ['40.7128, -74.0060', /outside Texas/],
  ])('refuses %s while it is being typed, and draws no pin there', async (value, why) => {
    mount();
    await open(/Set the position/);
    type(value);

    expect(screen.getByRole('alert')).toHaveTextContent(why);
    expect(save()).toBeDisabled();
    expect(map.props!.pin).toBeNull();
  });

  it('lets a demo property be anywhere, as the server does', async () => {
    mount(NOWHERE, STANDARD, { sourceSystem: 'demo' });
    await open(/Set the position/);
    type('14.5995, 120.9842');

    expect(screen.queryByRole('alert')).toBeNull();
    expect(save()).toBeEnabled();
  });

  it('opens on the position it has, and will not save it back unchanged', async () => {
    mount({ at: FOUND, fromAddress: FOUND, approximate: false });
    await open(/Correct the position/);

    expect(screen.getByLabelText('Latitude and longitude')).toHaveValue('29.800000, -95.200000');
    expect(map.props!.view).toEqual({ ...FOUND, zoom: 17 });
    expect(save()).toBeDisabled();
  });

  it('waits for the other properties before it opens the map, and leaves this one out of them', async () => {
    locations.value = { data: [], isLoading: true };
    const view = mount({ at: FOUND, fromAddress: FOUND, approximate: false });
    fireEvent.click(screen.getByRole('button', { name: /Correct the position/ }));
    expect(screen.queryByTestId('map')).toBeNull();

    locations.value = { data: [{ id: 'building-1', ...FOUND }, { id: 'building-2', ...AT }], isLoading: false };
    view.rerender(
      <PropertyLocationCard
        geofence={STANDARD}
        location={{ at: FOUND, fromAddress: FOUND, approximate: false }}
        property={PROPERTY}
      />,
    );

    await screen.findByTestId('map');
    expect(map.props!.others).toEqual([{ id: 'building-2', ...AT }]);
  });
});

describe('taking the office’s position away', () => {
  it('goes back to where the address was found, saying where it had been', () => {
    mount({ at: AT, fromAddress: FOUND, approximate: false }, { ...STANDARD, centreMoved: true });
    fireEvent.click(screen.getByRole('button', { name: 'Go back to its address' }));

    expect(sent()).toEqual({
      propertyId: 'building-1',
      enterRadiusMeters: 30,
      exitRadiusMeters: 40,
      latitude: null,
      longitude: null,
    });
    act(() => answer().onSuccess());
    expect(screen.getByRole('status')).toHaveTextContent('Removed. The office had it at 29.875000, -95.183000.');
  });

  it('says plainly that it takes the property off the map when there is nothing to go back to', () => {
    mount({ at: AT, fromAddress: null, approximate: false }, { ...STANDARD, centreMoved: true });

    expect(screen.getByRole('button', { name: 'Take it off the map' })).toBeInTheDocument();
  });

  it('says so when it does not save', () => {
    mount({ at: AT, fromAddress: null, approximate: false }, { ...STANDARD, centreMoved: true });
    fireEvent.click(screen.getByRole('button', { name: 'Take it off the map' }));
    act(() => answer().onError(new Error('Too many requests.')));

    expect(screen.getByText('Too many requests.')).toBeInTheDocument();
  });
});
