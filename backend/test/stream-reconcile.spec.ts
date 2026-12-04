import 'reflect-metadata';

import { InspectionVideoService } from '../src/media/inspection-video.service';
import { StreamReconcileScheduler } from '../src/media/stream-reconcile.scheduler';

/**
 * The safety net for a Stream webhook that never arrives.
 *
 * `reconcileStuckVideos` existed, was documented for precisely this failure,
 * and nothing called it — so a lost delivery left a recording unplayable, with
 * no transcript, no findings and an area that never reached COMPLETED. These
 * tests exist so it stays wired.
 */
describe('recovering recordings whose webhook never arrived', () => {
  function scheduler(
    reconcile: jest.Mock,
    retry: jest.Mock = jest.fn().mockResolvedValue({ checked: 0, queued: 0 }),
  ) {
    return new StreamReconcileScheduler(
      {
        reconcileStuckVideos: reconcile,
        retryFailedAnalysis: retry,
      } as never,
      { releaseNeverArrivedUploads: jest.fn() } as never,
    );
  }

  afterEach(() => {
    delete process.env.STREAM_RECONCILE_CRON;
  });

  it('starts a job on init and stops it on destroy', () => {
    const instance = scheduler(jest.fn().mockResolvedValue({ checked: 0, reconciled: 0 }));

    instance.onModuleInit();
    expect((instance as unknown as { job?: { running?: boolean } }).job).toBeDefined();

    expect(() => instance.onModuleDestroy()).not.toThrow();
  });

  it('sweeps when the job fires', async () => {
    const reconcile = jest.fn().mockResolvedValue({ checked: 3, reconciled: 2 });
    const instance = scheduler(reconcile);

    await (instance as unknown as { sweep(): Promise<void> }).sweep();

    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('does not stack a second sweep on top of a slow one', async () => {
    // The interval is five minutes and a sweep is bounded, but a Cloudflare
    // call that hangs must not accumulate overlapping runs.
    let release!: (value: { checked: number; reconciled: number }) => void;
    const slow = new Promise<{ checked: number; reconciled: number }>((resolve) => {
      release = resolve;
    });
    const reconcile = jest.fn().mockReturnValueOnce(slow).mockResolvedValue({
      checked: 0,
      reconciled: 0,
    });
    const instance = scheduler(reconcile);
    const sweep = () => (instance as unknown as { sweep(): Promise<void> }).sweep();

    const first = sweep();
    await sweep();
    expect(reconcile).toHaveBeenCalledTimes(1);

    release({ checked: 1, reconciled: 0 });
    await first;

    // The guard releases with the run, so the next tick works normally.
    await sweep();
    expect(reconcile).toHaveBeenCalledTimes(2);
  });

  it('swallows a failure rather than taking the process down', async () => {
    // An unhandled rejection out of a cron callback exits the process. A failed
    // sweep is not worth an outage.
    const instance = scheduler(jest.fn().mockRejectedValue(new Error('cloudflare unreachable')));

    await expect(
      (instance as unknown as { sweep(): Promise<void> }).sweep(),
    ).resolves.toBeUndefined();
  });

  it('tries failed analysis again on every sweep, even when Cloudflare cannot be reached', async () => {
    // The retry needs nothing from Cloudflare's API, so an outage that fails the
    // reconcile is no reason to skip it.
    const retry = jest.fn().mockResolvedValue({ checked: 1, queued: 1 });
    const instance = scheduler(jest.fn().mockRejectedValue(new Error('cloudflare unreachable')), retry);
    const sweep = () => (instance as unknown as { sweep(): Promise<void> }).sweep();

    await sweep();
    await sweep();

    expect(retry).toHaveBeenCalledTimes(2);
  });

  it('survives a failed retry the same way', async () => {
    const instance = scheduler(
      jest.fn().mockResolvedValue({ checked: 0, reconciled: 0 }),
      jest.fn().mockRejectedValue(new Error('database unavailable')),
    );

    await expect(
      (instance as unknown as { sweep(): Promise<void> }).sweep(),
    ).resolves.toBeUndefined();
  });
});

/**
 * Playback when our record says "not ready" and Cloudflare disagrees.
 *
 * `readyAt` is written in one place — the webhook — so a delivery that never
 * arrives leaves it null while the rest of the record moves on. The observed
 * result was a recording whose badge read Ready, whose findings were present,
 * and whose player still said Cloudflare was preparing it, above a "Check
 * again" button that re-read the same null and could never succeed.
 */
describe('playback asks Cloudflare before reporting "still processing"', () => {
  const UID = 'uid-1';

  function build(video: unknown, afterApply: { readyAt: Date | null }) {
    const media = {
      id: 'media-1',
      provider: 'cloudflare_stream',
      streamUid: UID,
      storageKey: null,
      processingStatus: 'READY_FOR_REVIEW',
      readyAt: null,
      uploadStatus: 'UPLOADED',
      durationSeconds: 120,
      thumbnailUrl: null,
      failureMessage: null,
      inspectionId: 'insp-1',
      inspectionAreaId: 'area-1',
      organizationId: 'org-1',
    };
    const prisma = {
      inspectionMedia: {
        findFirst: jest.fn().mockResolvedValue(media),
        findUnique: jest.fn().mockResolvedValue({ ...media, ...afterApply }),
        update: jest.fn().mockResolvedValue({}),
      },
      inspectionArea: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const stream = {
      customerCode: 'cust',
      getVideo: jest.fn().mockResolvedValue(video),
      signPlaybackToken: jest.fn().mockReturnValue({ token: 'tok', expiresAt: new Date() }),
    };
    return { prisma, stream };
  }

  const reviewer = {
    id: 'u1',
    organizationId: 'org-1',
    permissions: ['inspections:read'],
  } as never;

  it('serves the recording when Cloudflare says the encode finished', async () => {
    const { prisma, stream } = build(
      {
        streamUid: UID,
        state: 'ready',
        durationSeconds: 120,
        widthPx: 1920,
        heightPx: 1080,
        thumbnailUrl: null,
        errorReasonText: null,
      },
      { readyAt: new Date() },
    );
    const service = new InspectionVideoService(prisma as never, stream as never);

    const result = await service.getPlayback(reviewer, 'media-1');

    expect(result.status).toBe('ready');
    expect(stream.getVideo).toHaveBeenCalledWith(UID);
  });

  it('still reports processing when Cloudflare is genuinely not finished', async () => {
    const { prisma, stream } = build(
      {
        streamUid: UID,
        state: 'inprogress',
        durationSeconds: null,
        widthPx: null,
        heightPx: null,
        thumbnailUrl: null,
        errorReasonText: null,
      },
      { readyAt: null },
    );
    const service = new InspectionVideoService(prisma as never, stream as never);

    await expect(service.getPlayback(reviewer, 'media-1')).resolves.toMatchObject({
      status: 'processing',
    });
  });

  it('reports processing rather than throwing when Cloudflare cannot be reached', async () => {
    // A provider outage must not turn a viewable area into an error page.
    const { prisma, stream } = build(null, { readyAt: null });
    stream.getVideo = jest.fn().mockRejectedValue(new Error('network'));
    const service = new InspectionVideoService(prisma as never, stream as never);

    await expect(service.getPlayback(reviewer, 'media-1')).resolves.toMatchObject({
      status: 'processing',
    });
  });
});

/**
 * Upload placeholders that never got their video (2026-12-04): ten empty links
 * held 300 of the plan's 1,000 minutes, and the plan filled on 703 minutes of
 * real video.
 */
describe('letting go of upload links whose video never arrived', () => {
  function scheduler(release: jest.Mock) {
    return new StreamReconcileScheduler(
      {
        reconcileStuckVideos: jest.fn().mockResolvedValue({ checked: 0, reconciled: 0 }),
        retryFailedAnalysis: jest.fn().mockResolvedValue({ checked: 0, queued: 0 }),
        settleOverdueLateVideos: jest.fn().mockResolvedValue({ checked: 0, settled: 0 }),
      } as never,
      { releaseNeverArrivedUploads: release } as never,
    );
  }
  const run = (instance: StreamReconcileScheduler) =>
    (instance as unknown as { releaseNeverArrived(): Promise<void> }).releaseNeverArrived();

  afterEach(() => {
    delete process.env.STREAM_RELEASE_CRON;
  });

  it('runs on its own hourly job, started on init and stopped on destroy', () => {
    const instance = scheduler(jest.fn());
    instance.onModuleInit();
    const job = (instance as unknown as { releaseJob?: { cronTime: { source: string } } }).releaseJob;
    expect(job?.cronTime.source).toBe('23 * * * *');
    expect(() => instance.onModuleDestroy()).not.toThrow();
  });

  it('is not part of the five-minute sweep', async () => {
    const release = jest.fn().mockResolvedValue({ listed: 0, released: [], failed: 0 });
    const instance = scheduler(release);
    await (instance as unknown as { sweep(): Promise<void> }).sweep();
    expect(release).not.toHaveBeenCalled();
  });

  it('lets placeholders go when the job fires, one run at a time', async () => {
    let finish!: (value: unknown) => void;
    const release = jest
      .fn()
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValue({ listed: 0, released: [], failed: 0 });
    const instance = scheduler(release);

    const first = run(instance);
    await run(instance);
    expect(release).toHaveBeenCalledTimes(1);

    finish({ listed: 1, released: [{ streamUid: 'uid-1', reservedMinutes: 30 }], failed: 0 });
    await first;
    await run(instance);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it('swallows a failure rather than taking the process down', async () => {
    const instance = scheduler(jest.fn().mockRejectedValue(new Error('cloudflare unreachable')));
    await expect(run(instance)).resolves.toBeUndefined();
  });
});

describe('a recording whose upload link Cloudflare no longer has', () => {
  function build(answers: Record<string, unknown>) {
    const stuck = Object.keys(answers).map((uid, index) => ({ id: `media-${index}`, streamUid: uid }));
    const prisma = {
      inspectionMedia: {
        findMany: jest.fn().mockResolvedValue(stuck),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const stream = {
      getVideo: jest.fn(async (uid: string) => {
        const answer = answers[uid];
        if (answer instanceof Error) throw answer;
        return answer;
      }),
    };
    return { prisma, stream, service: new InspectionVideoService(prisma as never, stream as never) };
  }

  it('goes to the back of the queue, so it cannot keep a lost webhook from being asked about', async () => {
    const { prisma, service } = build({ 'uid-released': null });

    await service.reconcileStuckVideos();

    expect(prisma.inspectionMedia.updateMany).toHaveBeenCalledWith({
      where: { id: 'media-0' },
      data: { updatedAt: expect.any(Date) },
    });
  });

  it('is left as it was when Cloudflare could not be asked', async () => {
    const { prisma, service } = build({ 'uid-1': new Error('cloudflare unreachable') });

    await expect(service.reconcileStuckVideos()).resolves.toEqual({ checked: 1, reconciled: 0 });

    expect(prisma.inspectionMedia.updateMany).not.toHaveBeenCalled();
  });
});
