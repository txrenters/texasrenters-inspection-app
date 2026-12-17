'use client';

import type { AdminProperty } from '@texasrenters/shared';
import Link from 'next/link';
import { useState } from 'react';

import { Panel } from '@/components/panel';
import { AddClientDialog } from '@/components/schedule/new-client';
import { Button } from '@/components/ui/button';
import { usePermissions } from '@/lib/auth';
import { usePropertyClient } from '@/lib/clients';

/**
 * The client an address made in this app is one of (the office, 2026-12-17:
 * "add new client an their address the same how as jobber works"): who to
 * call, where the lead came from, the other contacts, the billing address and
 * the client's other addresses. Read from this app's own record; shown only
 * for such an address, so a home from Propertyware asks nothing.
 */
export function PropertyClientCard({ property }: { property: AdminProperty }) {
  const propertyId = property.id;
  const client = usePropertyClient(propertyId, true);
  const permissions = usePermissions();
  const [adding, setAdding] = useState(false);
  if (client.isLoading)
    return (
      <Panel title="Client">
        <p className="text-muted-foreground px-4 py-3 text-sm" role="status">
          Loading the client…
        </p>
      </Panel>
    );
  if (client.isError)
    return (
      <Panel title="Client">
        <p className="text-destructive px-4 py-3 text-sm" role="alert">
          The client could not be read.
        </p>
      </Panel>
    );
  const item = client.data;
  // An address saved by itself (2026-12-17: "there is address and without client, then we can add client").
  if (!item)
    return (
      <Panel
        actions={
          permissions.has('inspections:manage') ? (
            <Button onClick={() => setAdding(true)} size="sm" variant="outline">
              Add client
            </Button>
          ) : null
        }
        title="Client"
      >
        <p className="text-muted-foreground px-4 py-3 text-sm">This address has no client yet. It was made in this app, and is not in Jobber or Propertyware.</p>
        <AddClientDialog onAdded={() => void client.refetch()} onClose={() => setAdding(false)} open={adding} property={property} />
      </Panel>
    );
  const person = [item.title, item.firstName, item.lastName].filter(Boolean).join(' ');
  const others = item.properties.filter((place) => place.id !== propertyId);
  const facts: Array<[string, React.ReactNode]> = [
    ['Name', item.name],
    // Where the company names the client, the person is said too.
    ['Contact', item.companyName && person ? person : null],
    ['Phone', item.phone ? <a href={`tel:${item.phone}`}>{item.phone}</a> : null],
    ['Email', item.email ? <a href={`mailto:${item.email}`}>{item.email}</a> : null],
    ['Lead source', item.leadSource],
    ['Billing address', item.billingAddress ?? 'The same as this address'],
  ];
  return (
    <Panel title="Client">
      <dl className="grid gap-x-6 gap-y-2 px-4 py-3 text-sm sm:grid-cols-[9rem_1fr]">
        {facts
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div className="contents" key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="text-heading [&_a]:underline [&_a]:underline-offset-2">{value}</dd>
            </div>
          ))}
        {item.contacts.length ? (
          <div className="contents">
            <dt className="text-muted-foreground">Other contacts</dt>
            <dd className="text-heading space-y-0.5">
              {item.contacts.map((contact, index) => (
                <p key={index}>{[contact.name, contact.phone, contact.email].filter(Boolean).join(' · ')}</p>
              ))}
            </dd>
          </div>
        ) : null}
        {others.length ? (
          <div className="contents">
            <dt className="text-muted-foreground">Other addresses</dt>
            <dd className="space-y-0.5">
              {others.map((place) => (
                <p key={place.id}>
                  <Link className="text-primary underline underline-offset-2" href={`/properties/${place.id}`}>
                    {place.address}
                  </Link>
                </p>
              ))}
            </dd>
          </div>
        ) : null}
      </dl>
      <p className="text-muted-foreground border-t px-4 py-2 text-xs">Made in this app. It is not in Jobber or Propertyware.</p>
    </Panel>
  );
}
