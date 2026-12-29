'use client';

import type { OtherMaterials, VisitNotes } from '@texasrenters/shared';
import { useQuery } from '@tanstack/react-query';

import { api } from './api';

/**
 * What a technician wrote and photographed on a work order's visit
 * (2026-12-28). Read once when the job's page opens and kept for a minute:
 * one read of this app's own database, no timer, and nothing asked of Jobber
 * or a billed provider. A photograph is this app's own stored copy.
 */

const visit = (inspectionId: string) => `/api/v1/admin/inspections/${encodeURIComponent(inspectionId)}`;

/** Where one of the visit's photographs is read from: this app's own storage, through the API. */
export const visitPhotoPath = (inspectionId: string, photoId: string) =>
  `${visit(inspectionId)}/visit-photos/${encodeURIComponent(photoId)}/content`;

export const useVisitNotes = (inspectionId: string) =>
  useQuery({
    queryKey: ['admin', 'inspection', inspectionId, 'visit-notes'] as const,
    queryFn: ({ signal }) => api<VisitNotes>(`${visit(inspectionId)}/visit-notes`, { signal }),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

/**
 * What the technician used on the job that was not on the truck (2026-12-29).
 * Read once when the job's page opens and kept for a minute: one read of this
 * app's own database, no timer, nothing asked of Jobber or a billed provider.
 */
export const useOtherMaterials = (inspectionId: string) =>
  useQuery({
    queryKey: ['admin', 'inspection', inspectionId, 'other-materials'] as const,
    queryFn: ({ signal }) => api<OtherMaterials>(`${visit(inspectionId)}/other-materials`, { signal }),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
