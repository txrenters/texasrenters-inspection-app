'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { PageHeader } from '@/components/page-header';
import { ErrorState, PageSkeleton } from '@/components/states';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';

/**
 * What Jobber's API has for the things this app guessed at (2026-12-05, after
 * a dragged visit's order came back "Jobber rejected the query"): the inputs a
 * visit is edited with, the mutations that bear on a visit, and the records the
 * job and client pages read. Shown as text to copy.
 *
 * One request to this app an open, which reads Jobber at most once an hour.
 * Introspection only: no record is read and nothing is changed.
 */
export default function JobberSchemaPage() {
  const check = useQuery({
    queryKey: ['admin', 'jobber', 'schema-check'] as const,
    queryFn: ({ signal }) => api<unknown>('/api/v1/admin/integrations/jobber/schema-check', { signal }),
    staleTime: 60 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const [copied, setCopied] = useState(false);
  if (check.isLoading) return <PageSkeleton />;
  if (check.isError || !check.data) return <ErrorState error={check.error} retry={() => void check.refetch()} />;
  const text = JSON.stringify(check.data, null, 2);
  return (
    <div className="space-y-4">
      <PageHeader
        actions={
          <Button
            onClick={() => {
              void navigator.clipboard.writeText(text).then(() => setCopied(true));
            }}
          >
            {copied ? 'Copied' : 'Copy all'}
          </Button>
        }
        description="What Jobber's API accepts for editing a visit and for the job and client pages. Read-only: nothing in Jobber is changed."
        title="Jobber schema check"
      />
      <pre aria-label="Jobber schema" className="bg-card max-h-[70vh] overflow-auto rounded-xl border p-4 text-xs">
        {text}
      </pre>
    </div>
  );
}
