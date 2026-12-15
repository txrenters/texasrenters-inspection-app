'use client';

import { GEOFENCE_RADIUS_BOUNDS, geofenceRadiusProblem, type AdminPropertyGeofence } from '@texasrenters/shared';
import { InfoIcon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { usePermissions } from '@/lib/auth';
import { useAdminMutations } from '@/lib/queries';

/**
 * How close a technician has to be for this property to count as visited.
 *
 * The number the hours on the Timesheet are computed from. Until this existed
 * nothing in the system could write it, so all 589 properties ran on 40 m in /
 * 60 m out whether that suited a suburban house, a twelve-acre lot or a
 * forty-unit complex — and an office looking at a ring drawn over the wrong
 * shape had nowhere to say so.
 *
 * Deliberately plain about what the two numbers are for. "Arrival" and
 * "departure" rather than "enter" and "exit" radius, because the person
 * setting them is reading a timesheet, not a specification, and the gap
 * between them is the one thing they have to understand to set them sensibly.
 */
export function PropertyGeofenceCard({
  propertyId,
  geofence,
  demo = false,
}: {
  propertyId: string;
  geofence: AdminPropertyGeofence;
  /**
   * A demo property (the office, 2026-12-15, testing the timesheet from
   * outside Texas: "can i use my current location? ... i just want to check
   * the time if it is legit counting"). It has no real address to be at, so it
   * can be put where whoever is testing is now -- the browser's own position,
   * asked for once on the click -- and their phone is then "at the property".
   * Never offered on a real property: its place decides what somebody is paid.
   */
  demo?: boolean;
}) {
  const { has } = usePermissions();
  const canChange = has('properties:manage');
  const { setPropertyGeofence, clearPropertyGeofence } = useAdminMutations();

  const [enter, setEnter] = useState(String(geofence.enterRadiusMeters));
  const [exit, setExit] = useState(String(geofence.exitRadiusMeters));
  const [saved, setSaved] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const numbers = { enter: Number(enter), exit: Number(exit) };
  /**
   * Checked here with the server's own function, so the office reads the
   * reason while typing rather than after a round trip that failed.
   */
  const problem =
    enter.trim() === '' || exit.trim() === ''
      ? 'Give both distances.'
      : geofenceRadiusProblem(numbers.enter, numbers.exit);
  const unchanged =
    numbers.enter === geofence.enterRadiusMeters && numbers.exit === geofence.exitRadiusMeters;
  const busy = setPropertyGeofence.isPending || clearPropertyGeofence.isPending;
  const [locating, setLocating] = useState(false);
  /** The browser is asked where it is, once; that becomes the demo property's place for time. */
  const putHere = () => {
    setFailed(null);
    setSaved(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setFailed('This browser cannot say where it is.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocating(false);
        const latitude = Number(position.coords.latitude.toFixed(6));
        const longitude = Number(position.coords.longitude.toFixed(6));
        const within = Math.round(position.coords.accuracy);
        setPropertyGeofence.mutate(
          { propertyId, enterRadiusMeters: numbers.enter, exitRadiusMeters: numbers.exit, latitude, longitude },
          {
            onSuccess: () =>
              setSaved(
                `This demo property is now where you are (the browser was sure to within ${within}m). ${
                  within > numbers.enter ? 'That is wider than the arrival distance: raise it, or the phone may read as outside. ' : ''
                }A phone here with its shift on counts as on site.`,
              ),
            onError: (error) => setFailed(error instanceof Error ? error.message : 'It did not save.'),
          },
        );
      },
      (error) => {
        setLocating(false);
        setFailed(error.code === error.PERMISSION_DENIED ? 'The browser was not allowed to say where it is.' : 'The browser could not say where it is.');
      },
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  };

  // No margin of its own: the page spaces its sections, and a card that also
  // pushed itself down left a double gap above it (console-development).
  return (
    <Card>
      <CardHeader>
        <CardTitle variant="label">Time on site</CardTitle>
        {/*
          The rules behind the two numbers, one click away rather than three
          paragraphs under them (console-development). The gap between them is
          the one thing somebody has to understand to set them sensibly, so it
          stays a click from the fields rather than only in a rejection.
        */}
        <CardAction>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                aria-label="How the distances work"
                className="text-muted-foreground"
                size="icon-sm"
                variant="ghost"
              >
                <InfoIcon />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-96 max-w-[calc(100vw-2rem)] space-y-2 text-sm leading-relaxed">
              <p>
                How close a technician has to be for this property to count as visited. The hours on
                the Timesheet are read from these distances.
              </p>
              <p>
                The second distance has to be the larger one. A technician is on site once they are
                inside the first, and counted as gone only once they are past the second — the gap is
                what stops the clock starting and stopping while somebody stands near the edge of a
                driveway. Between {GEOFENCE_RADIUS_BOUNDS.minMeters} and{' '}
                {GEOFENCE_RADIUS_BOUNDS.maxMeters} metres.
              </p>
              {geofence.centreMoved ? (
                <p>
                  The map, the routing and the drive-time estimates still use the geocoded pin; only
                  the time is measured from the moved centre.
                </p>
              ) : null}
            </PopoverContent>
          </Popover>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-end gap-4">
          <label className="text-muted-foreground flex flex-col gap-1 text-xs">
            Arrival within
            <span className="flex items-center gap-1">
              <Input
                className="w-24 font-mono tabular-nums"
                disabled={!canChange || busy}
                inputMode="numeric"
                onChange={(event) => setEnter(event.target.value)}
                value={enter}
              />
              <span className="text-foreground text-sm">m</span>
            </span>
          </label>
          <label className="text-muted-foreground flex flex-col gap-1 text-xs">
            Left after
            <span className="flex items-center gap-1">
              <Input
                className="w-24 font-mono tabular-nums"
                disabled={!canChange || busy}
                inputMode="numeric"
                onChange={(event) => setExit(event.target.value)}
                value={exit}
              />
              <span className="text-foreground text-sm">m</span>
            </span>
          </label>
          {canChange ? (
            <>
              <Button
                disabled={Boolean(problem) || unchanged || busy}
                onClick={() => {
                  setFailed(null);
                  setPropertyGeofence.mutate(
                    {
                      propertyId,
                      enterRadiusMeters: numbers.enter,
                      exitRadiusMeters: numbers.exit,
                    },
                    {
                      onSuccess: () => setSaved(`Saved: on site within ${numbers.enter}m.`),
                      onError: (error) =>
                        setFailed(error instanceof Error ? error.message : 'It did not save.'),
                    },
                  );
                }}
                size="sm"
              >
                {setPropertyGeofence.isPending ? 'Saving…' : 'Save'}
              </Button>
              {/*
                Only where there is something to undo. Offering it on a property
                already on the defaults would suggest the defaults were somebody's
                decision, which is the distinction `set` exists to keep.
              */}
              {geofence.set ? (
                <Button
                  disabled={busy}
                  onClick={() => {
                    setFailed(null);
                    clearPropertyGeofence.mutate(
                      { propertyId },
                      {
                        onSuccess: (result) => {
                          setEnter(String(result.enterRadiusMeters));
                          setExit(String(result.exitRadiusMeters));
                          setSaved('Back to the standard distances.');
                        },
                        onError: (error) =>
                          setFailed(error instanceof Error ? error.message : 'It did not clear.'),
                      },
                    );
                  }}
                  size="sm"
                  variant="secondary"
                >
                  Use the standard distances
                </Button>
              ) : null}
            </>
          ) : null}
        </div>

        {demo && canChange ? (
          <div>
            <Button disabled={Boolean(problem) || busy || locating} onClick={putHere} size="sm" variant="outline">
              {locating ? 'Finding where you are…' : 'Put this demo property where I am now'}
            </Button>
          </div>
        ) : null}
        {problem && canChange ? <p className="text-warning text-xs">{problem}</p> : null}
        {failed ? <p className="text-destructive text-xs">{failed}</p> : null}
        {!problem && saved ? <p className="text-muted-foreground text-xs">{saved}</p> : null}

        {!geofence.set ? (
          <p className="text-muted-foreground text-xs">
            Nobody has set this property’s own distances, so it uses the standard ones.
          </p>
        ) : null}
        {/* What this property's circle is, kept in view; the why is in the (i). */}
        {geofence.centreMoved ? (
          <p className="text-muted-foreground text-xs">
            The centre of this property’s circle has been moved off the geocoded pin.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
