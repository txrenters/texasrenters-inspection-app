'use client';

import type { RouteOrderResult } from '@texasrenters/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { api, queryString } from './api';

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
