'use client';

import 'mapbox-gl/dist/mapbox-gl.css';

import { useEffect, useState, type ReactNode, type RefObject } from 'react';
import Map, { FullscreenControl, NavigationControl, useMap } from 'react-map-gl/mapbox';
import { useTheme } from 'next-themes';

import { useMapFailure } from '@/components/map-error';
import { GroupingRadiusLayer, type MapPoint } from '@/components/map-layers';
import {
  CrewLayers,
  PortfolioLayers,
  type CrewOptions,
  type PortfolioOptions,
} from '@/components/map-portfolio';
import { MAPBOX_TOKEN, mapboxTokenProblem } from '@/components/mapbox-token';
import { MapSettings, useMapPreferences, type MapTypeKey } from '@/components/map-settings';
import { usePermissions } from '@/lib/auth';
import { countMapLoad, MAPS_PAUSED_FOR_THE_MONTH, mapsPaused } from '@/lib/mapbox-month';
import { usePropertyLocations, useTechnicianLocations } from '@/lib/queries';

/**
 * One map, for every map in this console.
 *
 * The office asked for this twice. The technician map and the quarter's maps
 * were built separately, so a feature added to one simply did not exist on the
 * other — the grouping radius went onto the technician map, and the office then
 * went looking for it on the plan they actually rebuild a quarter against.
 * "Create the unified map so we can use it everywhere."
 *
 * So the shell lives here: the token, the basemap and its dark variant, the
 * reader's remembered map type and tilt, the grouping radius, the zoom and
 * fullscreen controls, and the one error that is worth taking a map away for.
 * What each page puts *on* the map — pins, routes, rings, circles — is its own,
 * and arrives as children.
 *
 * Must be loaded with `ssr: false` by every page that uses it. Mapbox GL
 * touches `window` and measures its container, neither of which exists on a
 * server.
 */

/**
 * The map each of the reader's choices draws on.
 *
 * Only the roadmap has a dark variant. Satellite imagery is neither light nor
 * dark — it is a photograph — and swapping it for something darker at night
 * would be changing the data to match the furniture.
 */
const MAP_STYLES: Record<MapTypeKey, { light: string; dark: string }> = {
  roadmap: {
    light: 'mapbox://styles/mapbox/streets-v12',
    dark: 'mapbox://styles/mapbox/dark-v11',
  },
  terrain: {
    light: 'mapbox://styles/mapbox/outdoors-v12',
    dark: 'mapbox://styles/mapbox/outdoors-v12',
  },
  satellite: {
    light: 'mapbox://styles/mapbox/satellite-v9',
    dark: 'mapbox://styles/mapbox/satellite-v9',
  },
  hybrid: {
    light: 'mapbox://styles/mapbox/satellite-streets-v12',
    dark: 'mapbox://styles/mapbox/satellite-streets-v12',
  },
};

/** Said plainly, rather than rendering a grey rectangle nobody can diagnose. */
export function MapUnavailable({ children }: { children: ReactNode }) {
  return (
    <div className="bg-card text-muted-foreground flex h-full w-full items-center justify-center rounded-lg border p-6 text-center text-sm">
      <p>{children}</p>
    </div>
  );
}

/**
 * Tilt, applied to the live camera rather than through a controlled prop.
 *
 * Making `pitch` a prop of `<Map>` puts the camera under React's control, and
 * then every fly-to and follow has to round-trip through state to survive a
 * render. This leaves the camera where it belongs — with the map — and only
 * nudges the angle when the reader asks for a different one.
 *
 * `easeTo` carries no `originalEvent`, so this does not read as the reader
 * taking the camera.
 */
function MapPitch({ degrees }: { degrees: number }) {
  const { current: map } = useMap();

  useEffect(() => {
    if (!map) return;
    map.easeTo({ pitch: degrees, duration: 300 });
  }, [map, degrees]);

  return null;
}

/**
 * One map load, on the month's count. Mapbox bills a load each time a map is
 * created, and this is mounted inside the map: once for each one created, and
 * never for a page showing a reason instead of a map.
 */
function CountsMapLoad({ pause }: { pause: (paused: boolean) => void }) {
  useEffect(() => {
    void countMapLoad().then((allowed) => {
      if (!allowed) pause(true);
    });
  }, [pause]);

  return null;
}

/**
 * The map redrawn to the size of its box whenever the box changes (2026-12-07).
 *
 * Mapbox follows the browser window and nothing else. A box that changes size
 * on its own -- the Schedule's map is as tall as the room under it, a card
 * opens beside it, a sidebar closes -- kept the picture of the old box: cut off
 * where the box shrank, an empty strip where it grew. The Schedule's map was
 * drawn 456px tall in a box of 400.
 *
 * `resize()` redraws the map that is already loaded: it is not a map load, is
 * not billed, and does nothing when the box is the size it was.
 *
 * A page that changes the box itself, frame after frame as it scrolls, is
 * handed `fit` to call as it does: a redraw asked for from a scroll is drawn
 * in that same frame, while one found here, after the layout, is drawn a frame
 * late with an empty map in between.
 */
function MapFitsItsBox({ fit: handed }: { fit?: RefObject<(() => void) | null> }) {
  const { current: map } = useMap();

  useEffect(() => {
    if (!map) return;
    const fit = () => {
      const canvas = map.getCanvas();
      const was = `${canvas.width}x${canvas.height}`;
      map.resize();
      if (`${canvas.width}x${canvas.height}` !== was) map.triggerRepaint();
    };
    if (handed) handed.current = fit;
    const watcher = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    watcher?.observe(map.getContainer());
    return () => {
      watcher?.disconnect();
      if (handed) handed.current = null;
    };
  }, [map, handed]);

  return null;
}

/** Stable empties, so a map with nothing on it does not re-render its layers. */
const NO_PROPERTIES: readonly never[] = [];

export function ConsoleMap({
  children,
  crew,
  fit,
  initialView,
  portfolio,
  radiusPoints = [],
  settingsSlot = true,
  controls,
  unavailable,
}: {
  children?: ReactNode;
  /**
   * A page's own buttons for the map's top-left corner, such as a Legend. They
   * sit in one row with the map settings, never in a corner of their own: the
   * technician map's Legend was placed exactly over "Basemap" and the two
   * labels printed on top of each other (v2.5.183).
   */
  controls?: ReactNode;
  /**
   * Filled with "redraw the map to its box now", for a page that changes the
   * height of the box as it scrolls. Every other change of size is seen here.
   */
  fit?: RefObject<(() => void) | null>;
  /** Where the map opens, before anything has been framed. */
  initialView: { longitude: number; latitude: number; zoom: number };
  /**
   * What the grouping-radius overlay draws around, when the reader turns it on.
   *
   * Empty is a map that simply has nothing to group — the control still
   * appears, because it is a property of the console's map rather than of one
   * page, and a control that comes and goes between pages is one nobody
   * remembers exists.
   */
  radiusPoints?: readonly MapPoint[];
  /**
   * Every property, drawn as the Group maker draws it: a disc each in its
   * group's colour that opens on a click, and geofence rings.
   *
   * **This is what makes the console one map.** The office asked for the
   * technician map and the quarter's maps to agree -- "same geocoding, same
   * Venn diagram" -- and they could not while each drew its own. Turned on,
   * the grouping radius is drawn around the whole portfolio as well, so the
   * overlaps read the same on every page: which properties could share a day
   * is a fact about the portfolio, not about whichever page it is looked at on.
   *
   * `true` fetches the portfolio; an object passes the page's own list and
   * says which properties it is about.
   */
  portfolio?: boolean | PortfolioOptions;
  /**
   * The crew, as the technician map draws them. Behind `technicians:locate`
   * wherever it is turned on: where a named person is at a given minute is not
   * something a schedule-reader gets for free because the map is shared.
   */
  crew?: boolean | CrewOptions;
  /** The map-type and radius control. Off for a map that is a thumbnail. */
  settingsSlot?: boolean;
  /**
   * Something to say instead of a map, decided by the page — "no visit in this
   * quarter has a day yet", and the like. The token and a refused map are
   * handled here, because those are the same on every page.
   */
  unavailable?: ReactNode;
}) {
  const { resolvedTheme } = useTheme();
  const dark = resolvedTheme === 'dark';
  const [preferences, setPreferences] = useMapPreferences();
  const [failure, onError] = useMapFailure();
  const [paused, setPaused] = useState(mapsPaused);

  /**
   * The portfolio and the crew, fetched here only when a page turns them on
   * and does not hand its own over -- and each only behind its own permission,
   * so a map never asks for something it knows will be refused.
   */
  const permissions = usePermissions();
  const portfolioOptions = portfolio === true ? {} : portfolio || null;
  const crewOptions = crew === true ? {} : crew || null;
  const fetchedProperties = usePropertyLocations(
    Boolean(portfolioOptions) && !portfolioOptions?.properties && permissions.has('properties:read'),
  );
  const fetchedCrew = useTechnicianLocations(
    Boolean(crewOptions) && !crewOptions?.positions && permissions.has('technicians:locate'),
  );
  const properties = portfolioOptions?.properties ?? fetchedProperties.data ?? NO_PROPERTIES;
  const positions = crewOptions?.positions ?? fetchedCrew.data ?? NO_PROPERTIES;

  const tokenProblem = mapboxTokenProblem(MAPBOX_TOKEN);
  if (tokenProblem) return <MapUnavailable>{tokenProblem}</MapUnavailable>;
  if (failure) return <MapUnavailable>{failure}</MapUnavailable>;
  if (unavailable) return <MapUnavailable>{unavailable}</MapUnavailable>;
  if (paused) return <MapUnavailable>{MAPS_PAUSED_FOR_THE_MONTH}</MapUnavailable>;

  const style = MAP_STYLES[preferences.mapType];

  return (
    // `isolate`: the map is its own stacking context. Pages order their pins
    // with z-indexes in the hundreds, and without this those competed with the
    // whole page -- a map's pins drew over a dialog opened above it.
    <div className="relative isolate h-full w-full">
      <Map
        initialViewState={initialView}
        mapStyle={dark ? style.dark : style.light}
        mapboxAccessToken={MAPBOX_TOKEN}
        onError={onError}
        /* One world. Mapbox repeats the map horizontally when zoomed out, so
           without this a technician can appear in two places at once and the
           properties are drawn three times over. */
        renderWorldCopies={false}
        style={{ width: '100%', height: '100%', borderRadius: '0.5rem' }}
      >
        <CountsMapLoad pause={setPaused} />
        {/* 45° is the angle a vector basemap has buildings modelled for. */}
        <MapPitch degrees={preferences.tilted ? 45 : 0} />
        <MapFitsItsBox fit={fit} />

        {/* Before the children, so the circles sit under whatever the page
            draws on top of them. Layer order is mount order.

            Around the whole portfolio whenever the portfolio is shown: the
            same Venn diagram on every page. */}
        <GroupingRadiusLayer
          points={portfolioOptions ? properties : radiusPoints}
          radiusMeters={preferences.groupingRadiusMeters}
        />
        {portfolioOptions ? (
          <PortfolioLayers
            highlighted={portfolioOptions.highlighted ?? null}
            otherProperties={preferences.otherProperties}
            pins={portfolioOptions.pins ?? null}
            properties={properties}
            selectedPropertyId={portfolioOptions.selectedPropertyId ?? null}
            searched={portfolioOptions.searched ?? null}
            visits={portfolioOptions.visits ?? null}
            zones={preferences.zones}
          />
        ) : null}

        {children}

        {/* After the page's own layers, as the technician map always drew
            them: the ring of a vague fix over the route, not under it. */}
        {crewOptions ? (
          <CrewLayers
            colors={crewOptions.colors ?? null}
            labelled={crewOptions.labelled}
            now={crewOptions.now}
            onSelect={crewOptions.onSelect}
            positions={positions}
            selectedTechnicianId={crewOptions.selectedTechnicianId ?? null}
            // The page's word for each phone, or every marker works one out
            // from its position alone and can disagree with its own row.
            statuses={crewOptions.statuses}
            tracks={crewOptions.tracks}
          />
        ) : null}

        <NavigationControl position="top-right" showCompass visualizePitch />
        <FullscreenControl position="top-right" />
      </Map>

      {/* Outside the map on purpose: the settings still open, and still
          remember, when the map itself will not load. */}
      {settingsSlot || controls ? (
        // Short of the zoom and fullscreen buttons on the right, and wrapping
        // rather than running under them on a narrow map.
        <div className="absolute top-3 left-3 z-10 flex max-w-[calc(100%-4rem)] flex-wrap items-start gap-2">
          {settingsSlot ? (
            <MapSettings onChange={setPreferences} portfolio={Boolean(portfolioOptions)} preferences={preferences} />
          ) : null}
          {controls}
        </div>
      ) : null}
    </div>
  );
}
