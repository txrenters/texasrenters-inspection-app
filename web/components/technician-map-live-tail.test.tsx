import type { LiveFix, TechnicianPosition, TechnicianTrail } from '@texasrenters/shared';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The live end of a technician's line on the map (production, 2026-12-10).
 *
 * Between fetches of the trail, a minute apart, the line ran on to the marker
 * in one straight stretch from wherever the trail ended: 1,188 m of it after a
 * minute at 86 km/h, across a park where the road curved. It now runs through
 * every fix that came over the socket since.
 */

// No WebGL here: a source shows the data it was given.
vi.mock('react-map-gl/mapbox', () => ({
  Layer: () => null,
  Source: ({ data, id }: { data: unknown; id: string }) => (
    <script data-source={id} type="application/json">
      {JSON.stringify(data)}
    </script>
  ),
  useMap: () => ({ current: undefined }),
}));

const { TrailLayer } = await import('./technician-map');

const T0 = Date.parse('2026-12-10T20:41:00.000Z');
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const NORTH = 30.31;
const EAST = -95.46;

/** Driving north; the road then turns east. */
const trail: TechnicianTrail = {
  technicianId: 'tech-1',
  fixes: 2,
  segments: [
    {
      startedAt: at(-60),
      endedAt: at(0),
      points: [
        [NORTH - 0.004, EAST],
        [NORTH, EAST],
      ],
      times: [T0 - 60_000, T0],
    },
  ],
};

const fix = (seconds: number, north: number, east: number): LiveFix => ({
  latitude: NORTH + north,
  longitude: EAST + east,
  recordedAt: at(seconds),
  accuracyMeters: 5,
  speedMetersPerSecond: 14,
});
const CORNER = [fix(5, 0.0006, 0), fix(10, 0.0012, 0), fix(15, 0.0012, 0.0007), fix(20, 0.0012, 0.0014)];

const position = (last: LiveFix): TechnicianPosition => ({
  id: 'ping-last',
  technicianId: 'tech-1',
  latitude: last.latitude,
  longitude: last.longitude,
  accuracyMeters: 5,
  batteryPercent: null,
  headingDegrees: 90,
  speedMetersPerSecond: 14,
  recordedAt: last.recordedAt,
  technician: { id: 'tech-1', displayName: 'Example Technician' },
});

function drawnLine(liveFixes: Readonly<Record<string, readonly LiveFix[]>> | null) {
  const { container } = render(
    <TrailLayer
      colors={new Map([['tech-1', '#0f766e']])}
      live
      liveFixes={liveFixes}
      positions={[position(CORNER.at(-1)!)]}
      selectedTechnicianId={null}
      trails={[trail]}
    />,
  );
  const data = JSON.parse(container.querySelector('[data-source="technician-trails"]')!.textContent!) as {
    features: { properties: { kind: string }; geometry: { coordinates: [number, number][] } }[];
  };
  return data.features.find((feature) => feature.properties.kind === 'line')!.geometry.coordinates;
}

describe('the live end of the line', () => {
  it('runs through every fix since the trail, turning the corner the road turns', () => {
    const line = drawnLine({ 'tech-1': CORNER.slice(0, -1) });

    expect(line.slice(-4)).toEqual(CORNER.map((each) => [each.longitude, each.latitude]));
    expect(line).toContainEqual([EAST, NORTH + 0.0012]);
  });

  it('runs straight to the marker only when nothing else has come', () => {
    const line = drawnLine(null);

    expect(line).toHaveLength(3);
    expect(line.at(-2)).toEqual([EAST, NORTH]);
  });
});
