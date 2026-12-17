import { describe, expect, it } from 'vitest';

import { onFileBelowInstructions, onFileTenants, type InspectionOnFile } from '../src/contracts/inspection-on-file';

/**
 * The tenant and the way in that a job's page shows below its instructions
 * (the office, 2026-12-17). Every name, number and code here is invented.
 */

describe('the tenants on file', () => {
  it('is the lease’s contact from Propertyware where no work order names one', () => {
    expect(onFileTenants([], { name: 'Sample Tenant', phones: ['(555) 010-0100', '555-010-0100'], email: 'tenant@example.test' })).toEqual([
      { name: 'Sample Tenant', phones: ['(555) 010-0100'], email: 'tenant@example.test', source: 'PROPERTYWARE' },
    ]);
  });

  it('puts the work order’s own tenant first and adds the contact only when it says something new', () => {
    const fromWorkOrder = [{ name: 'Sample Tenant', phone: '5550100100', email: null }];
    // The same person, the same number written another way: one tenant, with the email Propertyware has.
    expect(onFileTenants(fromWorkOrder, { name: 'sample  tenant', phones: ['+1 (555) 010-0100'], email: 'tenant@example.test' })).toEqual([
      { name: 'Sample Tenant', phones: ['5550100100'], email: 'tenant@example.test', source: 'WORK_ORDER' },
    ]);
    // Another spelling of the name with nothing new is not a second tenant.
    expect(onFileTenants(fromWorkOrder, { name: 'Tenant, Sample', phones: ['555-010-0100'], email: null })).toHaveLength(1);
    // A different number is somebody to call, and is added.
    expect(onFileTenants(fromWorkOrder, { name: 'Other Person', phones: ['555-010-0199'], email: null })).toEqual([
      { name: 'Sample Tenant', phones: ['5550100100'], email: null, source: 'WORK_ORDER' },
      { name: 'Other Person', phones: ['555-010-0199'], email: null, source: 'PROPERTYWARE' },
    ]);
  });

  it('is nobody for a vacant property, and drops a work order tenant that says nothing', () => {
    expect(onFileTenants([{ name: ' ', phone: null, email: null }], null)).toEqual([]);
    expect(onFileTenants([], { name: null, phones: [], email: null })).toEqual([]);
  });
});

describe('what goes below the instructions', () => {
  const onFile: InspectionOnFile = {
    tenants: [{ name: 'Sample Tenant', phones: ['(555) 010-0100', '555-010-0199'], email: 'tenant@example.test', source: 'PROPERTYWARE' }],
    access: [
      { label: 'Gate Code', value: '4321' },
      { label: 'Lockbox Code', value: '7788' },
      { label: 'Key Information', value: 'Key under the grey mat' },
    ],
  };

  it('is all of it for a job with no instructions', () => {
    expect(onFileBelowInstructions(onFile, null)).toEqual(onFile);
    expect(onFileBelowInstructions(onFile, '  ')).toEqual(onFile);
  });

  it('does not say twice a number or a code the instructions already carry', () => {
    const below = onFileBelowInstructions(
      onFile,
      'Leaking tap - Sample Tenant - 555.010.0100\nGate Code: 4321\nLock box 7788 on the side door\ntenant@example.test',
    );
    expect(below.tenants).toEqual([{ name: 'Sample Tenant', phones: ['555-010-0199'], email: null, source: 'PROPERTYWARE' }]);
    expect(below.access).toEqual([{ label: 'Key Information', value: 'Key under the grey mat' }]);
  });

  it('leaves a tenant out when nothing of theirs is new', () => {
    const below = onFileBelowInstructions(
      { tenants: [{ name: 'Sample Tenant', phones: ['555-010-0100'], email: null, source: 'WORK_ORDER' }], access: [] },
      'Tenant: Sample Tenant 5550100100',
    );
    expect(below.tenants).toEqual([]);
  });

  it('still shows a code that only turns up inside an address or a number', () => {
    // "4321" is in the street number and in a phone; neither line is the gate code.
    const below = onFileBelowInstructions(onFile, '4321 Invented Rd\nCall 555-014-4321 first\nThe gate sticks, push hard');
    expect(below.access.map((field) => field.label)).toContain('Gate Code');
    // "17788" is not the lockbox code 7788.
    expect(onFileBelowInstructions(onFile, 'Lockbox 17788').access.map((field) => field.label)).toContain('Lockbox Code');
  });
});
