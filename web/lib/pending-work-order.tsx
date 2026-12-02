'use client';

import type { AdminInspection } from '@texasrenters/shared';
import { createContext, useContext } from 'react';

/**
 * The work order somebody chose "Create job" for on the Work orders page (the
 * office, 2026-12-03: "create a job button then it goes to calendar make it
 * manual first"). The Schedule holds it while they choose the person and the
 * day by hand; the small window's Job form opens already filled from it.
 *
 * It is carried in the address (`?wo=`), so a refresh keeps it and Cancel, or
 * the job being saved, lets it go. Nothing is made or sent by carrying it.
 */
export interface PendingWorkOrder {
  /** The work order as the list has it; null while it is being read, or when there is none. */
  order: AdminInspection | null;
  clear: () => void;
}

const NONE: PendingWorkOrder = { order: null, clear: () => undefined };
const Context = createContext<PendingWorkOrder>(NONE);

export const PendingWorkOrderProvider = Context.Provider;
export const usePendingWorkOrder = () => useContext(Context);
