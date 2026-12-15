'use client';

import { useState } from 'react';

import { ClientView } from '@/components/jobs/jobber-client-view';
import { ErrorState, PageSkeleton } from '@/components/states';
import { useJobberClient, usePropertyJobberClients } from '@/lib/jobber-jobs';
import { cn } from '@/lib/utils';

/**
 * A property's Jobber client, on the property's own page (the office,
 * 2026-12-16, with the Jobber client page beside the property page: "why there
 * are two propert detail? ... can we integrate together? because we are
 * removing jobber as we speak"). The client's contacts, work, billing, schedule
 * and notes, as the client page lays them out, under the property they are for.
 *
 * Read-only, and read only when the tab is opened: one request to this app for
 * which client the office linked, then the client page's own request -- which
 * the server answers from its copy when Jobber was read in the last five
 * minutes, and caps a day. Nothing is polled and nothing is written.
 *
 * A property linked to more than one client (a landlord's and a tenant's)
 * shows the first and offers the others by name.
 */
export function PropertyJobberClient({ propertyId }: { propertyId: string }) {
  const clients = usePropertyJobberClients(propertyId);
  const [chosen, setChosen] = useState<string | null>(null);

  if (clients.isLoading) return <PageSkeleton />;
  if (clients.isError) return <ErrorState error={clients.error} retry={() => void clients.refetch()} />;
  const list = clients.data ?? [];
  if (!list.length)
    return (
      <p className="bg-card text-muted-foreground rounded-xl border px-4 py-6 text-sm" role="note">
        No Jobber client is linked to this property, so there is no Jobber work, billing or schedule to show for it. Jobs made in
        this app are under Inspections.
      </p>
    );
  const id = list.some((client) => client.jobberClientId === chosen) ? chosen! : list[0]!.jobberClientId;

  return (
    <div className="space-y-3">
      {list.length > 1 ? (
        <div aria-label="Client" className="flex flex-wrap gap-2" role="group">
          {list.map((client) => (
            <button
              aria-pressed={client.jobberClientId === id}
              className={cn(
                'focus-visible:ring-ring/50 rounded-full border px-3 py-1 text-xs font-medium outline-none focus-visible:ring-[3px]',
                client.jobberClientId === id ? 'bg-primary text-primary-foreground border-primary' : 'hover:bg-accent',
              )}
              key={client.jobberClientId}
              onClick={() => setChosen(client.jobberClientId)}
              type="button"
            >
              {client.name ?? 'Client'}
            </button>
          ))}
        </div>
      ) : null}
      <OneClient id={id} key={id} />
    </div>
  );
}

function OneClient({ id }: { id: string }) {
  const client = useJobberClient(id);
  if (client.isLoading) return <PageSkeleton />;
  if (client.isError || !client.data) return <ErrorState error={client.error} retry={() => void client.refetch()} />;
  return <ClientView client={client.data} embedded />;
}
