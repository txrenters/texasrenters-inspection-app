import type { JobFile } from '@/src/domain/models';
import { visitIsPaused, workedMs } from '@/src/utils/work-order-visit';
import { dialable, directionsUrl, mailingAddress, onMyWayUrl, postalLine, workOrderContacts, workOrderDetails, workOrderNumber } from '@/src/utils/work-order-visit';

/**
 * A work order's own visit screen (the office, 2026-12-21): its number and who
 * to call, read from what the phone is already sent for the job.
 */

const NOTES = [
  'Work order #45050 (Propertyware 8370225212)',
  'General Maintenance · Service Request',
  'Priority High · Occupied · Authorized to enter: Yes',
  'Tenant: Ada Example (555) 010-0000 ada@example.test',
  'Tenant: Ben Example',
  '',
  'The kitchen tap drips.',
].join('\n');

const file = (over: Partial<JobFile> = {}): JobFile => ({
  tenantNames: ['Cara Example'],
  tenantPhones: ['555-010-1111'],
  access: [],
  filterSizes: [],
  ...over,
});

describe('the work order number', () => {
  it("is read from the hand-off's notes, and is nothing when they do not say", () => {
    expect(workOrderNumber(NOTES)).toBe('45050');
    expect(workOrderNumber('Fix the tap')).toBeNull();
    expect(workOrderNumber(null)).toBeNull();
  });
});

describe('who to call', () => {
  it("is the work order's own tenants, each with the numbers written beside them", () => {
    expect(workOrderContacts(file(), NOTES)).toEqual([
      { name: 'Ada Example', phones: [{ display: '(555) 010-0000', dial: '5550100000' }] },
      { name: 'Ben Example', phones: [] },
    ]);
  });

  it("is the office's file on the lease when the work order names nobody", () => {
    expect(workOrderContacts(file(), 'Work order #1\n\nFix the tap')).toEqual([
      { name: 'Cara Example', phones: [{ display: '555-010-1111', dial: '5550101111' }] },
    ]);
  });

  it("borrows the file's numbers when the work order gave names alone", () => {
    expect(workOrderContacts(file(), 'Tenant: Ben Example')).toEqual([
      { name: 'Ben Example', phones: [{ display: '555-010-1111', dial: '5550101111' }] },
    ]);
  });

  it('lists nobody when neither says, and no number twice', () => {
    expect(workOrderContacts(undefined, null)).toEqual([]);
    const twice = workOrderContacts(file(), 'Tenant: Ada Example 555-010-0000\nTenant: Ben Example +1 555 010 0000');
    expect(twice.map((contact) => contact.phones.length)).toEqual([1, 0]);
  });

  it('does not offer to ring something that is not a number', () => {
    expect(dialable('ext 12')).toBeNull();
    expect(dialable('+1 555 010 0000')).toEqual({ display: '+1 555 010 0000', dial: '+15550100000' });
  });
});

describe('directions', () => {
  it("opens the phone's own maps app on the whole address", () => {
    expect(directionsUrl('12 Sample St', 'Porter, TX 77365')).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=12%20Sample%20St%2C%20Porter%2C%20TX%2077365',
    );
    // As the server writes it, with our own unit label after the street.
    expect(mailingAddress('10 Sample Ct · Unit 2', 'The Woodlands, TX, 77354-4164')).toBe('10 Sample Ct, The Woodlands, TX 77354-4164');
    expect(postalLine('The Woodlands, TX, 77354')).toBe('The Woodlands, TX 77354');
    expect(postalLine(null)).toBe('');
    expect(directionsUrl('12 Sample St', null)).toContain('destination=12%20Sample%20St');
  });
});

// The office, 2026-12-21: "we deffirentiate instructions with details".
describe("a work order's Details", () => {
  it('are the description the maintenance app sent, and empty when it sent none', () => {
    expect(workOrderDetails({ description: ' The kitchen tap drips. ' }, NOTES)).toBe('The kitchen tap drips.');
    expect(workOrderDetails({ description: null }, NOTES)).toBe('');
  });

  it("are the hand-off's whole note from a server that does not send the description yet", () => {
    expect(workOrderDetails(undefined, NOTES)).toBe(NOTES);
    expect(workOrderDetails(undefined, null)).toBe('');
  });
});

describe('On my way', () => {
  it("opens a text to the tenant with the words written, for the technician to send", () => {
    const url = onMyWayUrl('5550100000', '12 Sample St');
    expect(url.startsWith('sms:5550100000?body=')).toBe(true);
    expect(decodeURIComponent(url.split('body=')[1] ?? '')).toContain('on my way to 12 Sample St.');
  });
});

// The office, 2026-12-21: "can we add pause in time?" -- working time only.
describe('the time a visit was worked', () => {
  const at = (time: string) => `2026-12-21T${time}:00.000Z`;
  const now = new Date(at('17:00')).getTime();

  it('is its start to now less the pauses, and stands still while paused', () => {
    const pauses = [
      { startedAt: at('15:30'), endedAt: at('16:00') },
      { startedAt: at('16:30'), endedAt: null },
    ];
    // 15:00 to 17:00 is two hours; half an hour was paused, and the last half hour still is.
    expect(workedMs({ startedAt: at('15:00'), pauses }, now)).toBe(60 * 60_000);
    expect(workedMs({ startedAt: at('15:00'), pauses }, now + 10 * 60_000)).toBe(60 * 60_000);
    expect(visitIsPaused(pauses)).toBe(true);
    expect(visitIsPaused(pauses.slice(0, 1))).toBe(false);
    expect(visitIsPaused(undefined)).toBe(false);
  });

  it('ends an open pause at the end of a visit completed while paused', () => {
    expect(
      workedMs({ startedAt: at('15:00'), submittedAt: at('16:00'), pauses: [{ startedAt: at('15:45'), endedAt: null }] }, now),
    ).toBe(45 * 60_000);
  });

  it('is the whole of it with no pauses, nothing before a start, and never below zero', () => {
    expect(workedMs({ startedAt: at('15:00') }, now)).toBe(2 * 60 * 60_000);
    expect(workedMs({}, now)).toBeNull();
    expect(workedMs({ startedAt: at('18:00') }, now)).toBe(0);
  });
});
