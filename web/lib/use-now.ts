'use client';

import { useEffect, useState } from 'react';

/**
 * The clock, ticking, so "8 s ago" and "12 min behind" stay true while nobody
 * touches the page.
 *
 * One of these per page, handed down, wherever several things on it must agree
 * about what time it is: the technician map's header, filter, rows and pins
 * each read the clock for themselves and, a second apart, called the same
 * phone live and not (2026-12-09).
 */
export function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
