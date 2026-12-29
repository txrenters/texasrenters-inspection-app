import type { PropertyPosition } from '@texasrenters/shared';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Placing a property on the map: the pin follows the click and the drag, and the map follows the pin. */

type MapEvent = { lngLat: { lat: number; lng: number } };
type Listener = (event: MapEvent) => void;
const map = vi.hoisted(() => ({
  listeners: new Set<Listener>(),
  inView: true,
  zoom: 13,
  easeTo: vi.fn(),
  canvas: { style: { cursor: '' } },
}));
const current = vi.hoisted(() => ({
  getCanvas: () => map.canvas,
  getBounds: () => ({ contains: () => map.inView }),
  getZoom: () => map.zoom,
  easeTo: map.easeTo,
  on: (_event: string, listener: Listener) => map.listeners.add(listener),
  off: (_event: string, listener: Listener) => map.listeners.delete(listener),
}));
const marker = vi.hoisted(() => ({ props: null as null | { draggable: boolean; onDragEnd: Listener; latitude: number } }));
vi.mock('react-map-gl/mapbox', () => ({
  Marker: (props: NonNullable<typeof marker.props>) => {
    marker.props = props;
    return <div data-testid="pin" />;
  },
  useMap: () => ({ current }),
}));
// The console's map has its own tests: here, what it is asked to draw.
const consoleMap = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock('@/components/console-map', () => ({
  ConsoleMap: ({ children, ...props }: { children: React.ReactNode }) => {
    consoleMap.props = props;
    return <div>{children}</div>;
  },
}));

const { PropertyLocationMap } = await import('./property-location-map');

const VIEW = { latitude: 29.8, longitude: -95.2, zoom: 13 };
const PIN = { latitude: 29.875, longitude: -95.183 };
const OTHERS = [{ id: 'building-2' }] as PropertyPosition[];

beforeEach(() => {
  map.listeners.clear();
  map.inView = true;
  map.easeTo.mockClear();
  marker.props = null;
});

describe('placing a property on the map', () => {
  it('opens where it is told, among the other properties, with no pin yet', () => {
    render(<PropertyLocationMap onPlace={vi.fn()} others={OTHERS} pin={null} view={VIEW} />);

    expect(consoleMap.props).toMatchObject({ initialView: VIEW, portfolio: { properties: OTHERS } });
    expect(screen.queryByTestId('pin')).toBeNull();
  });

  it('puts the pin where the map is clicked', () => {
    const onPlace = vi.fn();
    render(<PropertyLocationMap onPlace={onPlace} others={[]} pin={null} view={VIEW} />);

    act(() => map.listeners.forEach((listener) => listener({ lngLat: { lat: 29.875, lng: -95.183 } })));

    expect(onPlace).toHaveBeenCalledExactlyOnceWith(PIN);
  });

  it('puts it where it is dragged', () => {
    const onPlace = vi.fn();
    render(<PropertyLocationMap onPlace={onPlace} others={[]} pin={PIN} view={VIEW} />);

    expect(marker.props!.draggable).toBe(true);
    act(() => marker.props!.onDragEnd({ lngLat: { lat: 29.876, lng: -95.184 } }));

    expect(onPlace).toHaveBeenCalledExactlyOnceWith({ latitude: 29.876, longitude: -95.184 });
  });

  it('goes to a pin typed in somewhere else, and stays still for one already on the screen', () => {
    const { rerender } = render(<PropertyLocationMap onPlace={vi.fn()} others={[]} pin={PIN} view={VIEW} />);
    expect(map.easeTo).not.toHaveBeenCalled();

    map.inView = false;
    rerender(<PropertyLocationMap onPlace={vi.fn()} others={[]} pin={{ latitude: 30.1, longitude: -95.5 }} view={VIEW} />);

    expect(map.easeTo).toHaveBeenCalledExactlyOnceWith({ center: [-95.5, 30.1], zoom: 16 });
  });

  it('stops listening once it is closed', () => {
    const { unmount } = render(<PropertyLocationMap onPlace={vi.fn()} others={[]} pin={null} view={VIEW} />);
    expect(map.listeners.size).toBe(1);
    unmount();
    expect(map.listeners.size).toBe(0);
  });
});
