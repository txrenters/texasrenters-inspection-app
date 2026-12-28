'use client';

import type { JobberDayComparison, RouteOrderRequest, RouteOrderResult, RouteOrdersResult } from '@texasrenters/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { api, queryString } from './api';
import { calendarRows, oneCardPerJob, peopleOf, sortVisits, visitName, visitStart } from './schedule-calendar';

const PATH = '/api/v1/admin/schedule/route-order';

/** "5.4 mi" for 8,690 metres: the way round, as the crow flies. */
export const milesLabel = (meters: number): string => `${(meters / 1609.344).toFixed(1)} mi`;

/**
 * "Optimize route" for a technician's day, and taking its order off again
 * (2026-12-22). One request to this app each; the server asks no map
 * provider, and answers the same stops from what it saved. The day is read
 * again after either, since the order is carried on its visits.
 */
export function useRouteOrder() {
  const client = useQueryClient();
  const onSuccess = () => void client.invalidateQueries({ queryKey: ['admin', 'jobber', 'day'] });
  return {
    optimize: useMutation({
      mutationFn: (input: { technicianId: string; date: string }) =>
        api<RouteOrderResult>(`${PATH}/optimize`, { method: 'POST', body: JSON.stringify(input) }),
      onSuccess,
    }),
    // Jobber's "Optimize anytime appointments" window (2026-12-28): the days of the people ticked, in one
    // request to this app. No map provider is asked by it either.
    optimizeMany: useMutation({
      mutationFn: (routes: RouteOrderRequest[]) =>
        api<RouteOrdersResult>(`${PATH}/optimize-many`, { method: 'POST', body: JSON.stringify({ routes }) }),
      onSuccess,
    }),
    // The order the office dragged a person's Anytime cards into (2026-12-23): visits and tasks of this app.
    setByHand: useMutation({
      mutationFn: (input: { technicianId: string; date: string; ids: string[] }) =>
        api<{ saved: number }>(`${PATH}/by-hand`, { method: 'POST', body: JSON.stringify(input) }),
      onSuccess,
    }),
    clear: useMutation({
      mutationFn: (input: { technicianId: string; date: string }) => api<{ cleared: boolean }>(`${PATH}${queryString(input)}`, { method: 'DELETE' }),
      onSuccess,
    }),
  };
}

/** What the office is told once a day is put in order. */
export function routeOrderWords(result: RouteOrderResult, name: string): { title: string; description: string } {
  if (result.placed < 2)
    return {
      title: `Nothing to put in order for ${name}`,
      description:
        result.unplaced > 0
          ? 'Their Anytime visits that day have no place on the map yet.'
          : 'They have fewer than two Anytime visits that day.',
    };
  const stops = `${result.placed} Anytime ${result.placed === 1 ? 'visit' : 'visits'}`;
  const left = result.unplaced ? ` ${result.unplaced} with no place on the map ${result.unplaced === 1 ? 'is' : 'are'} last.` : '';
  return {
    title: `${name}’s route is in order`,
    description: `${stops}, ${milesLabel(result.meters)} as the crow flies.${left}${result.reused ? ' The same stops as before: the saved order.' : ''}`,
  };
}

/**
 * The first and the last of a person's Anytime visits of a day, as the Day
 * view lists them: what "Keep first appointment(s) as start of route(s)" and
 * "Keep last appointment(s) as end of route(s)" hold (2026-12-28). Read the
 * way the Day view's column is -- the same rows in the same order -- so the
 * visit held is the one the office sees at that end.
 *
 * Only a visit of this app counts, and none cancelled: a task, or work only
 * Jobber has, is not one of the stops put in order, so the first visit under
 * it is the first. Null where the person has no such visit that day.
 */
export function anytimeEnds(day: JobberDayComparison | undefined, technicianId: string): { first: string | null; last: string | null } {
  const column = sortVisits(
    oneCardPerJob(calendarRows(day)).filter((row) => peopleOf(row).includes(technicianId)),
    visitName,
  );
  const stops = column.filter((row) => !visitStart(row) && row.inspectionId && row.status !== 'CANCELLED').map((row) => row.inspectionId as string);
  return { first: stops[0] ?? null, last: stops.length ? (stops[stops.length - 1] as string) : null };
}

/** What the office is told once the window's days are put in order. */
export function routeOrdersWords(routes: readonly RouteOrderResult[]): { title: string; description: string } {
  const ordered = routes.filter((route) => route.placed >= 2);
  const fresh = ordered.filter((route) => !route.reused).length;
  const nothing = routes.length - ordered.length;
  if (!ordered.length)
    return {
      title: 'Nothing to put in order',
      description: 'Nobody picked has two or more Anytime visits with a place on the map on those days.',
    };
  const unplaced = ordered.reduce((sum, route) => sum + route.unplaced, 0);
  const parts = [
    `${milesLabel(ordered.reduce((sum, route) => sum + route.meters, 0))} in all, as the crow flies.`,
    fresh < ordered.length ? `${ordered.length - fresh} already in that order.` : '',
    unplaced ? `${unplaced} ${unplaced === 1 ? 'visit' : 'visits'} with no place on the map ${unplaced === 1 ? 'is' : 'are'} last.` : '',
    nothing ? `${nothing} ${nothing === 1 ? 'day' : 'days'} had nothing to put in order.` : '',
  ];
  return {
    title: `${ordered.length} ${ordered.length === 1 ? 'route is' : 'routes are'} in order`,
    description: parts.filter(Boolean).join(' '),
  };
}
