'use client';

import { useQuery } from '@tanstack/react-query';
import type { VideoStorageResponse, VideoStorageUsage } from '@texasrenters/shared';
import { HardDrive } from 'lucide-react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { api } from '@/lib/api';
import { usePermissions } from '@/lib/auth';

/**
 * Says so on every page when Cloudflare Stream's storage nears its plan.
 *
 * The plan filled on 2026-12-04 and Cloudflare refused every room video from
 * then on; the office found out from a technician's phone two hours later.
 * Shown from 90% of the plan, and as an error once there is no room for one
 * more take. Nothing is shown while there is room, when Stream is not set up,
 * or when Cloudflare did not answer.
 *
 * The server keeps the reading a quarter of an hour, so asking from every page
 * and every desk is still one look at Cloudflare in that time.
 */
export function VideoStorageBanner() {
  const { has } = usePermissions();
  const allowed = has('inspections:read');
  const { data } = useQuery({
    queryKey: ['admin', 'video-storage'],
    queryFn: ({ signal }) => api<VideoStorageResponse>('/api/v1/admin/video-storage', { signal }),
    enabled: allowed,
    staleTime: 5 * 60_000,
    refetchInterval: 15 * 60_000,
    retry: false,
  });
  const usage = data?.usage;
  if (!allowed || !usage || usage.state === 'OK') return null;
  const full = usage.state === 'FULL';
  return (
    <Alert variant={full ? 'destructive' : 'warning'} className="mb-4">
      <HardDrive aria-hidden />
      <AlertTitle>{full ? 'Video storage is full' : 'Video storage is nearly full'}</AlertTitle>
      <AlertDescription>
        <p>
          {minutesUsed(usage)}.{' '}
          {full
            ? 'Room videos cannot be sent until storage is added. Phones keep them and send them by themselves once there is room.'
            : 'Once it is full, room videos cannot be sent until storage is added.'}{' '}
          Add storage in Cloudflare: Stream, then Manage plan. Do not delete old videos to make room; they are move-in
          evidence.
        </p>
      </AlertDescription>
    </Alert>
  );
}

function minutesUsed(usage: VideoStorageUsage) {
  const stored = Math.round(usage.minutesStored).toLocaleString('en-US');
  return usage.minutesLimit === null
    ? `${stored} minutes of video stored`
    : `${stored} of ${Math.round(usage.minutesLimit).toLocaleString('en-US')} minutes of video stored`;
}
