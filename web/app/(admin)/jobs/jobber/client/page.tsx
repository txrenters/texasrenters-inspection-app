'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect } from 'react';

import { ClientView, onePropertyOf } from '@/components/jobs/jobber-client-view';
import { ErrorState, PageSkeleton } from '@/components/states';
import { useJobberClient } from '@/lib/jobber-jobs';

/**
 * One Jobber client, laid out as Jobber's own client page (the office,
 * 2026-12-04, with that page beside a visit's popup: "when property is click,
 * it will go to property page ... create that one"): its contact details, its
 * properties, the work for it, its billing, its schedule, and at the side what
 * it has paid, what it owes, and its notes.
 *
 * Read-only. One request to this app an open, nothing polled. The server reads
 * Jobber for the name, contacts and notes at most once in five minutes a
 * client; the properties, work, schedule and billing are this app's own
 * copies, so they hold what the sync and the invoice copy hold -- the page
 * says so, and points to Jobber for the rest.
 *
 * A row of the Client schedule opens Jobber's Visit details window, the same
 * one a card on the Schedule opens (the office, 2026-12-08, with Jobber's
 * beside it: "we should add a modal when clicked to each card"). That is one
 * read of that visit from Jobber a click, kept five minutes here and capped a
 * day by the server; opening the page reads none. Read-only on this page:
 * Mark Complete and Edit are the Schedule's.
 *
 * A client the office has linked to exactly one property here is that
 * property (the office, 2026-12-16, with this page beside the property's:
 * "why there are two propert detail? ... can we integrate together?"): the
 * page goes to the property's own, on its Jobs & billing tab, which shows the
 * same view from the same read. A client with no linked property, or with
 * several, stays here -- there is no one property to send it to.
 */
export default function JobberClientPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <JobberClient />
    </Suspense>
  );
}

function JobberClient() {
  const id = useSearchParams().get('id') ?? '';
  const router = useRouter();
  const client = useJobberClient(id);
  const propertyId = client.data ? onePropertyOf(client.data.properties) : null;
  useEffect(() => {
    if (propertyId) router.replace(`/properties/${propertyId}?tab=jobs`);
  }, [propertyId, router]);
  if (!id) return <ErrorState error={new Error('No client was named. Open one from a visit on the Schedule.')} />;
  if (client.isLoading || propertyId) return <PageSkeleton />;
  if (client.isError || !client.data) return <ErrorState error={client.error} retry={() => void client.refetch()} />;
  return <ClientView client={client.data} />;
}
