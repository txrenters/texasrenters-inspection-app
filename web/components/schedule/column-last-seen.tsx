'use client';

import type { TechnicianPhone, TechnicianPosition } from '@texasrenters/shared';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { StatusChip } from '@/components/technician-status-chip';
import { useTechnicianLocations, useTechnicianPhones } from '@/lib/queries';
import { motionOf } from '@/lib/technician-motion';
import { rowStatus, statusChip, statusDetail, type RowStatus } from '@/lib/technician-status';
import { useMotionTracks } from '@/lib/use-motion-tracks';
import { useNow } from '@/lib/use-now';

/**
 * The Technician map's "last seen", on the Day view's columns (the office,
 * 2026-12-29: "the technician map, there is last seen by technician, i want
 * you to bring it on calendar schedule").
 *
 * The same two reads the map makes -- every technician's last position and
 * their phone -- and the same rule and words (`rowStatus`, `statusChip`,
 * `statusDetail`), so a column can never say something the map does not. Both
 * are this app's own, kept by the socket and asked again each minute; no
 * provider is asked anything.
 *
 * Mounted only for today, and only for an account that may see where a
 * technician is (`technicians:locate`, the key both reads sit behind).
 */

export interface LastSeen {
  status: RowStatus;
  chip: string;
  /** "Phone last seen Fri 5:03 PM", "42 km/h, heading NE · 8 s ago". */
  detail: string | null;
}

const NO_POSITIONS: readonly TechnicianPosition[] = [];
const NO_PHONES: readonly TechnicianPhone[] = [];

/** Each technician's status, as the map's roster says it. Nobody the app has heard nothing about. */
export function lastSeenOf(
  positions: readonly TechnicianPosition[],
  phones: readonly TechnicianPhone[],
  motions: ReadonlyMap<string, ReturnType<typeof motionOf>>,
  now: number,
): Map<string, LastSeen> {
  const subjects = new Map<string, { position: TechnicianPosition | null; phone: TechnicianPhone | null }>();
  for (const position of positions) subjects.set(position.technicianId, { position, phone: null });
  for (const phone of phones) {
    const subject = subjects.get(phone.technicianId);
    if (subject) subject.phone = phone;
    else subjects.set(phone.technicianId, { position: null, phone });
  }
  const seen = new Map<string, LastSeen>();
  for (const [technicianId, subject] of subjects) {
    const motion = motions.get(technicianId) ?? null;
    const status = rowStatus(subject, motion, now);
    seen.set(technicianId, {
      status,
      chip: statusChip(status, subject.position, now),
      detail: statusDetail(subject, status, motion, now),
    });
  }
  return seen;
}

const LastSeenContext = createContext<ReadonlyMap<string, LastSeen> | null>(null);

/**
 * Round the Day view's columns. Off, it reads nothing and the columns say nothing.
 *
 * The reading is a sibling of the columns, not a wrapper that comes and goes:
 * going to today or away from it must not mount the Day view again, which
 * would drop a card in the middle of being dragged.
 */
export function LastSeenToday({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [seen, setSeen] = useState<ReadonlyMap<string, LastSeen> | null>(null);
  return (
    <LastSeenContext.Provider value={enabled ? seen : null}>
      {enabled ? <LastSeenRead onSeen={setSeen} /> : null}
      {children}
    </LastSeenContext.Provider>
  );
}

function LastSeenRead({ onSeen }: { onSeen: (seen: ReadonlyMap<string, LastSeen>) => void }) {
  const positions = useTechnicianLocations().data ?? NO_POSITIONS;
  const phones = useTechnicianPhones().data ?? NO_PHONES;
  const now = useNow(30_000);
  const tracks = useMotionTracks(positions);
  const seen = useMemo(() => {
    const motions = new Map([...tracks].map(([technicianId, track]) => [technicianId, motionOf(track, now)] as const));
    return lastSeenOf(positions, phones, motions, now);
  }, [positions, phones, tracks, now]);
  useEffect(() => onSeen(seen), [onSeen, seen]);
  return null;
}

/** Under a column's name: the map's chip, and when the phone was last heard from. */
export function ColumnLastSeen({ technicianId }: { technicianId: string | null }) {
  const seen = useContext(LastSeenContext);
  const mine = technicianId ? seen?.get(technicianId) : undefined;
  if (!mine) return null;
  return (
    <span className="flex max-w-full min-w-0 flex-col items-center gap-0.5" data-last-seen={mine.status}>
      <StatusChip label={mine.chip} status={mine.status} />
      {mine.detail ? (
        <span className="text-muted-foreground max-w-full text-center text-[11px] leading-snug font-normal tabular-nums">{mine.detail}</span>
      ) : null}
    </span>
  );
}
