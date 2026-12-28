'use client';

import type { PropertyPosition } from '@texasrenters/shared';
import { useEffect } from 'react';
import { Marker, useMap } from 'react-map-gl/mapbox';

import { ConsoleMap } from '@/components/console-map';
import type { Place } from '@/lib/property-place';

/** Close enough to tell one roof from the next, when the map has to go to the pin. */
const HOUSE_ZOOM = 16;

/** A click anywhere on the map puts the pin there. A click on another property opens it instead, as on every map. */
function PlacesOnClick({ onPlace }: { onPlace: (place: Place) => void }) {
  const { current: map } = useMap();

  useEffect(() => {
    if (!map) return;
    const place = (event: { lngLat: { lat: number; lng: number } }) =>
      onPlace({ latitude: event.lngLat.lat, longitude: event.lngLat.lng });
    map.getCanvas().style.cursor = 'crosshair';
    map.on('click', place);
    return () => {
      map.off('click', place);
    };
  }, [map, onPlace]);

  return null;
}

/** Goes to a pin that is off the screen, as one typed in is. One put down by a click is already in view, and the map stays still. */
function KeepsPinInView({ latitude, longitude }: Place) {
  const { current: map } = useMap();

  useEffect(() => {
    if (!map || map.getBounds()?.contains([longitude, latitude])) return;
    map.easeTo({ center: [longitude, latitude], zoom: Math.max(map.getZoom(), HOUSE_ZOOM) });
  }, [map, latitude, longitude]);

  return null;
}

/**
 * The map a property is placed on, among our other properties.
 *
 * One Mapbox map load each time it is opened, counted on the month by
 * `ConsoleMap`, and nothing after that: moving the pin, typing a position and
 * saving it ask Mapbox and the geocoders for nothing.
 *
 * Must be loaded with `ssr: false`: Mapbox GL touches `window` and measures its
 * container.
 */
export function PropertyLocationMap({
  onPlace,
  others,
  pin,
  view,
}: {
  onPlace: (place: Place) => void;
  /** Every other property, to find the street by. */
  others: readonly PropertyPosition[];
  pin: Place | null;
  /** Where it opens. Read once. */
  view: Place & { zoom: number };
}) {
  return (
    <ConsoleMap initialView={view} portfolio={{ properties: others }}>
      <PlacesOnClick onPlace={onPlace} />
      {pin ? (
        <>
          <KeepsPinInView latitude={pin.latitude} longitude={pin.longitude} />
          <Marker
            anchor="bottom"
            draggable
            latitude={pin.latitude}
            longitude={pin.longitude}
            onDragEnd={({ lngLat }) => onPlace({ latitude: lngLat.lat, longitude: lngLat.lng })}
            // Over every property's disc, which stop at 110.
            style={{ zIndex: 200 }}
          >
            <svg
              aria-hidden
              className="drop-shadow-[0_1px_2px_rgba(0,0,0,0.45)]"
              height="40"
              viewBox="0 0 30 40"
              width="30"
            >
              <path
                className="fill-map-property"
                d="M15 1.5C7.5 1.5 1.5 7.5 1.5 15c0 9.8 13.5 23.5 13.5 23.5S28.5 24.8 28.5 15c0-7.5-6-13.5-13.5-13.5z"
                stroke="#fff"
                strokeWidth="2"
              />
              <circle cx="15" cy="15" fill="#fff" r="5" />
            </svg>
          </Marker>
        </>
      ) : null}
    </ConsoleMap>
  );
}
