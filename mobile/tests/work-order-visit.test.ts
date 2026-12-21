import type { JobFile } from '@/src/domain/models';
import { dialable, directionsUrl, workOrderContacts, workOrderNumber } from '@/src/utils/work-order-visit';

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
    expect(directionsUrl('12 Sample St', null)).toContain('destination=12%20Sample%20St');
  });
});
