'use client';

import {
  isDemoProperty,
  propertyPositionProblem,
  type AdminProperty,
  type AdminPropertyGeofence,
  type AdminPropertyLocation,
} from '@texasrenters/shared';
import dynamic from 'next/dynamic';
import { useCallback, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { usePermissions } from '@/lib/auth';
import { formatAddress } from '@/lib/format';
import { openingView, parsePlace, placeText, type Place } from '@/lib/property-place';
import { useAdminMutations, usePropertyLocations } from '@/lib/queries';

const PropertyLocationMap = dynamic(
  () => import('./property-location-map').then((module) => module.PropertyLocationMap),
  { ssr: false, loading: () => <Skeleton className="h-full w-full rounded-lg" /> },
);

type PlacedProperty = Pick<
  AdminProperty,
  'id' | 'name' | 'addressLine1' | 'addressLine2' | 'city' | 'state' | 'postalCode' | 'sourceSystem'
>;

const failure = (error: unknown) => (error instanceof Error ? error.message : 'It did not save.');

/**
 * Where a property is on the map, and the way for the office to say so itself.
 *
 * A property whose address nothing can find -- a new street, mostly -- is on no
 * map, so the Group maker cannot put it in a group and a build gives its visits
 * no day. Two new homes missed a whole quarter's groups that way (2026-12-28),
 * and the only cure was a technician having already stood there.
 *
 * The office's position is kept as the centre of the property's circle, the
 * place every map, the planner and the time on site already read first, and
 * which the hourly address lookup never writes.
 */
export function PropertyLocationCard({
  geofence,
  location,
  property,
}: {
  geofence: AdminPropertyGeofence;
  location: AdminPropertyLocation;
  property: PlacedProperty;
}) {
  const canChange = usePermissions().has('properties:manage');
  const { setPropertyGeofence } = useAdminMutations();
  const [placing, setPlacing] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const { at, fromAddress, approximate } = location;
  const byOffice = geofence.centreMoved;

  const goBack = () => {
    setSaid(null);
    setFailed(null);
    setPropertyGeofence.mutate(
      {
        propertyId: property.id,
        enterRadiusMeters: geofence.enterRadiusMeters,
        exitRadiusMeters: geofence.exitRadiusMeters,
        latitude: null,
        longitude: null,
      },
      {
        // With the numbers, so a slip is put back by typing them in again.
        onSuccess: () => setSaid(at ? `Removed. The office had it at ${placeText(at)}.` : 'Removed.'),
        onError: (error) => setFailed(failure(error)),
      },
    );
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle variant="label">Map position</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1">
          {at ? <p className="font-mono text-sm font-medium tabular-nums">{placeText(at)}</p> : null}
          <p className={at && !approximate ? 'text-muted-foreground text-xs' : 'text-warning text-sm'}>
            {!at
              ? 'Not on the map: its address has not been found, as is common on a new street. No group can hold it, and a build gives its visits no day.'
              : byOffice
                ? fromAddress
                  ? 'Set by the office, in place of where its address was found.'
                  : 'Set by the office: its address has not been found.'
                : approximate
                  ? 'Only the middle of its ZIP code: its street was not found.'
                  : 'Where its address was found.'}
          </p>
        </div>

        {canChange ? (
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={setPropertyGeofence.isPending}
              onClick={() => {
                setSaid(null);
                setFailed(null);
                setPlacing(true);
              }}
              size="sm"
              variant={at ? 'outline' : 'default'}
            >
              {at ? 'Correct the position' : 'Set the position'}
            </Button>
            {byOffice ? (
              <Button disabled={setPropertyGeofence.isPending} onClick={goBack} size="sm" variant="ghost">
                {fromAddress ? 'Go back to its address' : 'Take it off the map'}
              </Button>
            ) : null}
          </div>
        ) : null}

        {failed ? <p className="text-destructive text-xs">{failed}</p> : null}
        {said ? (
          <p className="text-muted-foreground text-xs" role="status">
            {said}
          </p>
        ) : null}
      </CardContent>

      {placing ? (
        <PlaceDialog
          at={at}
          geofence={geofence}
          onClose={() => setPlacing(false)}
          onSaved={() => {
            setPlacing(false);
            setSaid('Saved. The maps and the Group maker have it now, and the next build can route it.');
          }}
          property={property}
        />
      ) : null}
    </Card>
  );
}

/** A pin on a map, or the two numbers: each writes the other, and only Save sends anything. */
function PlaceDialog({
  at,
  geofence,
  onClose,
  onSaved,
  property,
}: {
  at: Place | null;
  geofence: AdminPropertyGeofence;
  onClose: () => void;
  onSaved: () => void;
  property: PlacedProperty;
}) {
  const { setPropertyGeofence } = useAdminMutations();
  const locations = usePropertyLocations();
  const others = useMemo(
    () => (locations.data ?? []).filter((other) => other.id !== property.id),
    [locations.data, property.id],
  );

  const [text, setText] = useState(at ? placeText(at) : '');
  const [failed, setFailed] = useState<string | null>(null);
  const typed = parsePlace(text);
  const problem =
    text.trim() === ''
      ? null
      : !typed
        ? 'Give the latitude, then the longitude, each with at least four decimals, as in 29.7604, -95.3698.'
        : isDemoProperty(property)
          ? null
          : propertyPositionProblem(typed.latitude, typed.longitude);
  const pin = problem ? null : typed;
  const unchanged = Boolean(at && pin && placeText(at) === placeText(pin));

  const place = useCallback((next: Place) => {
    setFailed(null);
    setText(placeText(next));
  }, []);

  const save = () => {
    if (!pin) return;
    setFailed(null);
    setPropertyGeofence.mutate(
      {
        propertyId: property.id,
        enterRadiusMeters: geofence.enterRadiusMeters,
        exitRadiusMeters: geofence.exitRadiusMeters,
        latitude: pin.latitude,
        longitude: pin.longitude,
      },
      { onSuccess: onSaved, onError: (error) => setFailed(failure(error)) },
    );
  };

  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{at ? 'Correct the map position' : 'Set the map position'}</DialogTitle>
          <DialogDescription>{formatAddress(property)}</DialogDescription>
        </DialogHeader>

        {/* Opened once the other properties are read, because they decide where. */}
        <div className="h-[min(24rem,45dvh)]">
          {locations.isLoading ? (
            <Skeleton className="h-full w-full rounded-lg" />
          ) : (
            <PropertyLocationMap
              onPlace={place}
              others={others}
              pin={pin}
              view={openingView(property, at, others)}
            />
          )}
        </div>

        <Field>
          <FieldLabel htmlFor="property-place">Latitude and longitude</FieldLabel>
          <Input
            aria-describedby="property-place-help"
            autoComplete="off"
            className="font-mono tabular-nums"
            id="property-place"
            onChange={(event) => {
              setFailed(null);
              setText(event.target.value);
            }}
            placeholder="29.7604, -95.3698"
            value={text}
          />
          <FieldDescription id="property-place-help">
            Click the house on the map, or paste the two numbers here: in Google Maps, right-click the house and
            click them to copy. Time on site is measured from this point too.
          </FieldDescription>
          {problem || failed ? <FieldError>{problem ?? failed}</FieldError> : null}
        </Field>

        <DialogFooter>
          <Button onClick={onClose} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={!pin || unchanged || setPropertyGeofence.isPending} onClick={save} type="button">
            {setPropertyGeofence.isPending ? 'Saving…' : 'Save the position'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
