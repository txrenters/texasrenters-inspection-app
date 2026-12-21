import type { JobFile } from '@/src/domain/models';

/**
 * What a work order's visit screen shows that an inspection's does not (the
 * office, 2026-12-21: "we just need to differentiate the tbp and normal
 * maintenance work orders"): its number, and who to call at the door.
 *
 * Read from what the phone is already sent for every job -- the office's file
 * on the tenancy, and the notes the maintenance app's hand-off wrote -- so the
 * server sends nothing new for it.
 */

export interface WorkOrderPhone {
  /** As written. */
  display: string;
  /** Digits, with a leading + kept: what `tel:` and `sms:` take. */
  dial: string;
}

export interface WorkOrderContact {
  name: string;
  phones: WorkOrderPhone[];
}

/** A number somebody could ring: seven digits or more once the punctuation is gone. */
export function dialable(phone: string): WorkOrderPhone | null {
  const display = phone.trim();
  const digits = display.replace(/[^\d]/g, '');
  if (digits.length < 7) return null;
  return { display, dial: display.startsWith('+') ? `+${digits}` : digits };
}

/** "Work order #45050 (Propertyware 8370225212)" at the top of the hand-off's notes. */
export function workOrderNumber(notes: string | null | undefined): string | null {
  return /work order\s*#\s*(\d+)/i.exec(notes ?? '')?.[1] ?? null;
}

const PHONE = /(?:\+|\()?\d[\d\s().-]{5,}\d/g;
const EMAIL = /\S+@\S+/g;

/** The hand-off's "Tenant: Ada Example 555-010-0000 ada@example.test" lines. */
function contactsInNotes(notes: string): WorkOrderContact[] {
  return notes
    .split(/\r?\n/)
    .map((line) => /^\s*tenant:\s*(.+)$/i.exec(line)?.[1])
    .filter((rest): rest is string => Boolean(rest))
    .map((rest) => {
      const phones = (rest.match(PHONE) ?? []).map(dialable).filter((phone): phone is WorkOrderPhone => phone !== null);
      const name = rest.replace(PHONE, ' ').replace(EMAIL, ' ').replace(/\s+/g, ' ').trim();
      return { name: name || 'Tenant', phones };
    });
}

/**
 * Who lives there and how to reach them.
 *
 * The work order's own tenants first: the maintenance app names who reported
 * the problem. The office's file on the lease is used when the work order
 * named nobody, and adds its numbers when the work order gave a name alone.
 * No number is listed twice.
 */
export function workOrderContacts(file: JobFile | undefined, notes: string | null | undefined): WorkOrderContact[] {
  const onFile = (file?.tenantPhones ?? []).map(dialable).filter((phone): phone is WorkOrderPhone => phone !== null);
  const named = contactsInNotes(notes ?? '');
  const contacts: WorkOrderContact[] = named.length
    ? named
    : file?.tenantNames.length || onFile.length
      ? [{ name: file?.tenantNames.join(', ') || 'Tenant', phones: onFile }]
      : [];
  if (named.length && !named.some((contact) => contact.phones.length) && onFile.length && contacts[0])
    contacts[0] = { ...contacts[0], phones: onFile };
  const seen = new Set<string>();
  return contacts.map((contact) => ({
    ...contact,
    phones: contact.phones.filter((phone) => {
      const key = phone.dial.replace(/^\+?1(?=\d{10}$)/, '');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  }));
}

/** "The Woodlands, TX, 77354-4164" as an envelope has it: "The Woodlands, TX 77354-4164". */
export function postalLine(cityStateZip: string | null | undefined): string {
  return (cityStateZip ?? '').trim().replace(/,\s*(\d{5}(?:-\d{4})?)$/, ' $1');
}

/**
 * The whole address on one line, as a maps app reads it best: street, city,
 * state and zip. The unit the app writes after the street ("12 Sample St ·
 * Unit 2") is left out: it is our own label, and a maps search stumbles on it.
 */
export function mailingAddress(address: string, cityStateZip?: string | null): string {
  const street = address.split('·')[0]?.trim() ?? '';
  return [street, postalLine(cityStateZip)].filter(Boolean).join(', ');
}

/**
 * The phone's own maps app, on the whole address (the office, 2026-12-21,
 * after Directions seemed to look up the street alone: "it would be nice if
 * zipcode included"). Nothing of ours is asked, and nothing is billed.
 */
export function directionsUrl(address: string, cityStateZip?: string | null): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(mailingAddress(address, cityStateZip))}`;
}

/**
 * A work order's Details: the description the maintenance app sent, apart from
 * the office's Instructions (2026-12-21). A server from before it sent that
 * says nothing about the work order, and the hand-off's whole note is shown
 * instead, so nothing is hidden meanwhile.
 */
export function workOrderDetails(
  workOrder: { description: string | null } | undefined,
  notes: string | null | undefined,
): string {
  return (workOrder ? workOrder.description : notes)?.trim() ?? '';
}

/**
 * "On my way": the phone's own text app, to the tenant, with the words already
 * written. The technician presses send; nothing goes out from here, and no
 * message is billed to the office.
 */
export function onMyWayUrl(dial: string, address: string): string {
  const words = `Hello, this is your Texas Renters maintenance technician. I am on my way to ${address.trim()}.`;
  return `sms:${dial}?body=${encodeURIComponent(words)}`;
}

/** A pause in a work order's visit: Pause to the Resume after it; no end while it is still paused. */
export interface VisitPauseSpan {
  startedAt: string;
  endedAt: string | null;
}

/** Whether the visit's clock is stopped right now. */
export function visitIsPaused(pauses: readonly VisitPauseSpan[] | undefined): boolean {
  return (pauses ?? []).some((pause) => pause.endedAt === null);
}

/**
 * How long a visit has been worked (the office, 2026-12-21: "can we add pause
 * in time?" -- "Working time only"): its start to its end, or to now while it
 * runs, less every pause in between. A pause still open ends at the visit's
 * end, or at now. Null for a visit nobody has started; never below zero.
 */
export function workedMs(
  visit: { startedAt?: string | null; submittedAt?: string | null; pauses?: readonly VisitPauseSpan[] },
  now: number = Date.now(),
): number | null {
  const started = visit.startedAt ? new Date(visit.startedAt).getTime() : Number.NaN;
  if (Number.isNaN(started)) return null;
  const submitted = visit.submittedAt ? new Date(visit.submittedAt).getTime() : Number.NaN;
  const end = Number.isNaN(submitted) ? now : submitted;
  let paused = 0;
  for (const pause of visit.pauses ?? []) {
    const from = Math.max(started, new Date(pause.startedAt).getTime());
    const until = Math.min(end, pause.endedAt ? new Date(pause.endedAt).getTime() : end);
    if (Number.isFinite(from) && Number.isFinite(until) && until > from) paused += until - from;
  }
  return Math.max(0, end - started - paused);
}
