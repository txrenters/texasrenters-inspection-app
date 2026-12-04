import { generateKeyPairSync } from 'node:crypto';

import {
  CloudflareStreamService,
  saveFileName,
  STREAM_STORAGE_FULL_MESSAGE,
} from '../src/media/cloudflare-stream.service';

const ORIGINAL_ENV = { ...process.env };
const originalFetch = global.fetch;

function configure(extra: Record<string, string> = {}) {
  process.env.CLOUDFLARE_ACCOUNT_ID = 'acct-1';
  process.env.CLOUDFLARE_STREAM_API_TOKEN = 'super-secret-token';
  Object.assign(process.env, extra);
}

function mockFetch(response: Partial<Response> & { headers?: Headers }) {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: new Headers(),
    text: async () => '',
    json: async () => ({}),
    ...response,
  });
  global.fetch = fetchMock as never;
  return fetchMock;
}

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('Stream configuration', () => {
  it('reports itself unconfigured rather than failing at request time', () => {
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_STREAM_API_TOKEN;
    expect(new CloudflareStreamService().configured).toBe(false);
  });

  it('refuses an upload session with a 503 when credentials are absent', async () => {
    // The backend must still boot and serve every other feature on a machine
    // with no Cloudflare account; this is the difference between a clear answer
    // and a stack trace about undefined.
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    await expect(
      new CloudflareStreamService().createDirectUpload({
        uploadLengthBytes: 1,
        maxDurationSeconds: 1,
        metadata: {},
      }),
    ).rejects.toMatchObject({ code: 'STREAM_NOT_CONFIGURED' });
  });
});

describe('direct upload session', () => {
  it('takes the video id from Cloudflare header, not by parsing the upload URL', async () => {
    // The upload URL's shape is not a contract. Scraping a uid out of it would
    // keep working right up until Cloudflare changed the path, then fail
    // silently by storing a wrong id against real evidence.
    configure();
    mockFetch({
      headers: new Headers({
        location: 'https://upload.cloudflarestream.com/tus/NOT-THE-UID?tusv2=true',
        'stream-media-id': 'the-real-uid',
      }),
    });

    const result = await new CloudflareStreamService().createDirectUpload({
      uploadLengthBytes: 1024,
      maxDurationSeconds: 600,
      metadata: {},
    });
    expect(result.streamUid).toBe('the-real-uid');
    expect(result.uploadUrl).toContain('upload.cloudflarestream.com');
  });

  it('asks Cloudflare to require signed playback', async () => {
    // Inspection video is evidence about someone's home. Without this flag the
    // resulting video is publicly addressable to anyone holding the uid.
    configure();
    const fetchMock = mockFetch({
      headers: new Headers({ location: 'https://u/x', 'stream-media-id': 'uid' }),
    });

    await new CloudflareStreamService().createDirectUpload({
      uploadLengthBytes: 1024,
      maxDurationSeconds: 600,
      metadata: {},
    });
    const metadata = (fetchMock.mock.calls[0][1].headers as Record<string, string>)[
      'Upload-Metadata'
    ];
    expect(metadata).toContain('requiresignedurls');
    // A cap Cloudflare enforces server-side, so a client that lies about
    // duration still cannot store an unbounded video.
    expect(metadata).toContain('maxdurationseconds');
  });

  it('sends the length up front so tus can resume', async () => {
    configure();
    const fetchMock = mockFetch({
      headers: new Headers({ location: 'https://u/x', 'stream-media-id': 'uid' }),
    });

    await new CloudflareStreamService().createDirectUpload({
      uploadLengthBytes: 183421938,
      maxDurationSeconds: 600,
      metadata: {},
    });
    const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
    expect(headers['Upload-Length']).toBe('183421938');
    expect(headers['Tus-Resumable']).toBe('1.0.0');
  });

  it('fails loudly when Cloudflare answers without an upload location', async () => {
    configure();
    mockFetch({ headers: new Headers({ 'stream-media-id': 'uid' }) });
    await expect(
      new CloudflareStreamService().createDirectUpload({
        uploadLengthBytes: 1,
        maxDurationSeconds: 1,
        metadata: {},
      }),
    ).rejects.toMatchObject({ code: 'STREAM_UPLOAD_SESSION_FAILED' });
  });
});

describe('credential containment', () => {
  it('never puts the API token in a thrown error or a log line', async () => {
    // The single most damaging leak available here: this token can create and
    // delete every video in the account.
    configure();
    const logged: unknown[] = [];
    const service = new CloudflareStreamService();
    jest
      .spyOn((service as unknown as { logger: { error: (v: unknown) => void } }).logger, 'error')
      .mockImplementation((value: unknown) => {
        logged.push(value);
      });

    mockFetch({ ok: false, status: 403, text: async () => 'Cloudflare says: bad token' });
    const error = await service
      .createDirectUpload({ uploadLengthBytes: 1, maxDurationSeconds: 1, metadata: {} })
      .catch((thrown: Error) => thrown);

    const serialized = `${JSON.stringify(logged)}${JSON.stringify(error)}${String(error)}`;
    expect(serialized).not.toContain('super-secret-token');
    expect(serialized).not.toContain('Authorization');
  });

  it('surfaces a transport failure as a 502 rather than leaking the request', async () => {
    configure();
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNRESET')) as never;
    const service = new CloudflareStreamService();
    jest
      .spyOn((service as unknown as { logger: { error: () => void } }).logger, 'error')
      .mockImplementation(() => undefined);

    await expect(
      service.createDirectUpload({ uploadLengthBytes: 1, maxDurationSeconds: 1, metadata: {} }),
    ).rejects.toMatchObject({ code: 'STREAM_UNREACHABLE' });
  });
});

describe('signed playback tokens', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  it('refuses to mint a token when signing is not configured', () => {
    configure();
    expect(() => new CloudflareStreamService().signPlaybackToken('uid', 60)).toThrow(
      /not configured/i,
    );
  });

  it('mints a scoped, expiring token', () => {
    configure({
      CLOUDFLARE_STREAM_SIGNING_KEY_ID: 'key-1',
      CLOUDFLARE_STREAM_SIGNING_KEY_PEM: pem,
    });
    const { token, expiresAt } = new CloudflareStreamService().signPlaybackToken('uid-9', 300);

    const [, payloadPart] = token.split('.');
    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString()) as {
      sub: string;
      exp: number;
    };
    // Scoped to one video: a token for one inspection's walkthrough must not
    // open another's.
    expect(payload.sub).toBe('uid-9');
    // And it expires, so a leaked token is not a permanent grant.
    expect(payload.exp * 1000).toBeGreaterThan(Date.now());
    expect(payload.exp * 1000).toBeLessThanOrEqual(Date.now() + 300_000 + 1_000);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('accepts a base64-wrapped key, which is how it survives an env file', () => {
    // A raw PEM pasted into a .env loses its newlines and fails to parse with an
    // error that explains nothing.
    configure({
      CLOUDFLARE_STREAM_SIGNING_KEY_ID: 'key-1',
      CLOUDFLARE_STREAM_SIGNING_KEY_PEM: Buffer.from(pem).toString('base64'),
    });
    expect(() => new CloudflareStreamService().signPlaybackToken('uid', 60)).not.toThrow();
  });
});

/**
 * The office saves a recording as a file (2026-10-28). The link is Cloudflare's,
 * signed here; what it must carry, and must not, is checked against the live
 * account's behaviour: a token without `downloadable` gets a 403 on the MP4, and
 * `filename` is what makes Cloudflare answer it as an attachment.
 */
describe('a link that saves a recording', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const MP4 = 'https://customer-abc.cloudflarestream.com/uid-7/downloads/default.mp4';

  function signed() {
    configure({
      CLOUDFLARE_STREAM_SIGNING_KEY_ID: 'key-1',
      CLOUDFLARE_STREAM_SIGNING_KEY_PEM: pem,
    });
  }

  function payloadOf(url: string) {
    const token = new URL(url).pathname.split('/')[1];
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as {
      sub: string;
      exp: number;
      downloadable?: boolean;
    };
  }

  it('signs the MP4 for this video alone, allowed to download, for minutes', async () => {
    signed();
    mockFetch({ json: async () => ({ result: { default: { status: 'ready', url: MP4 } } }) });

    const link = await new CloudflareStreamService().saveLink('uid-7', '318_Kitchen');
    expect(link.status).toBe('ready');
    const { url } = link as { url: string };
    // The token stands where the uid was: unsigned, the file is a 401.
    expect(url).not.toContain('/uid-7/');
    const payload = payloadOf(url);
    expect(payload).toMatchObject({ sub: 'uid-7', downloadable: true });
    expect(payload.exp * 1000).toBeLessThanOrEqual(Date.now() + 10 * 60_000);
    expect(new URL(url).searchParams.get('filename')).toBe('318_Kitchen');
  });

  it('carries no credential of ours, only the one-video token', async () => {
    signed();
    mockFetch({ json: async () => ({ result: { default: { status: 'ready', url: MP4 } } }) });

    const link = await new CloudflareStreamService().saveLink('uid-7', 'x');
    const serialized = JSON.stringify(link);
    expect(serialized).not.toContain('super-secret-token');
    expect(serialized).not.toContain('acct-1');
    expect(serialized).not.toContain('PRIVATE KEY');
  });

  it('asks Cloudflare once and reports a render in progress rather than waiting', async () => {
    signed();
    const fetchMock = mockFetch({
      json: async () => ({ result: { default: { status: 'inprogress', percentComplete: 40 } } }),
    });

    await expect(new CloudflareStreamService().saveLink('uid-7', 'x')).resolves.toEqual({
      status: 'preparing',
      percentComplete: 40,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct-1/stream/uid-7/downloads',
    );
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST' });
  });

  it('says so when Cloudflare could not make the file', async () => {
    signed();
    mockFetch({ json: async () => ({ result: { default: { status: 'error' } } }) });
    const service = new CloudflareStreamService();
    jest
      .spyOn((service as unknown as { logger: { warn: () => void } }).logger, 'warn')
      .mockImplementation(() => undefined);

    await expect(service.saveLink('uid-7', 'x')).resolves.toEqual({ status: 'failed' });
  });

  it('refuses with a 503 where Stream is not configured', async () => {
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    await expect(new CloudflareStreamService().saveLink('uid-7', 'x')).rejects.toMatchObject({
      code: 'STREAM_NOT_CONFIGURED',
    });
  });
});

describe('the name a saved recording gets', () => {
  it('keeps the words apart, in the characters Cloudflare takes', () => {
    expect(saveFileName('318 Notional Harbor Ln, Unit B_Kitchen_2026-10-27')).toBe(
      '318_Notional_Harbor_Ln_Unit_B_Kitchen_2026-10-27',
    );
  });

  it('drops an accent rather than the letter under it', () => {
    expect(saveFileName('12 Ñandú Ct')).toBe('12_Nandu_Ct');
  });

  it('stays within 120 characters and is never empty', () => {
    expect(saveFileName('a'.repeat(300))).toHaveLength(120);
    expect(saveFileName('***')).toBe('recording');
  });
});

/**
 * Stream's plan filled on 2026-12-04 and Cloudflare refused every upload link;
 * the phone was told only "Cloudflare Stream rejected the request.".
 */
describe('a full storage plan', () => {
  const uploadInput = { uploadLengthBytes: 1024, maxDurationSeconds: 660, metadata: {} };

  /** Cloudflare's answers by path: the upload link, then the storage reading. */
  function cloudflare({
    create,
    usage,
  }: {
    create: { status: number; body?: string };
    usage?: { totalStorageMinutes: number; totalStorageMinutesLimit: number | null; videoCount: number } | 'down';
  }) {
    const fetchMock = jest.fn(async (url: string) => {
      if (url.endsWith('/stream/storage-usage')) {
        if (usage === 'down' || !usage)
          return { ok: false, status: 500, headers: new Headers(), text: async () => 'down', json: async () => ({}) };
        return { ok: true, status: 200, headers: new Headers(), text: async () => '', json: async () => ({ result: usage }) };
      }
      if (create.status === 201)
        return {
          ok: true,
          status: 201,
          headers: new Headers({ location: 'https://upload.cloudflarestream.com/tus/x', 'stream-media-id': 'uid-1' }),
          text: async () => '',
          json: async () => ({}),
        };
      return {
        ok: false,
        status: create.status,
        headers: new Headers(),
        text: async () => create.body ?? '',
        json: async () => ({}),
      };
    });
    global.fetch = fetchMock as never;
    return fetchMock;
  }

  it('names a refusal made while the plan has no room: 507 STREAM_STORAGE_FULL, which the phone asks again after', async () => {
    configure();
    cloudflare({
      create: { status: 429, body: '{"errors":[{"code":10000,"message":"Too many requests"}]}' },
      usage: { totalStorageMinutes: 1003, totalStorageMinutesLimit: 1000, videoCount: 372 },
    });

    const refused = new CloudflareStreamService().createDirectUpload(uploadInput);
    await expect(refused).rejects.toMatchObject({ code: 'STREAM_STORAGE_FULL' });
    await expect(refused).rejects.toMatchObject({ status: 507 });
    await expect(refused).rejects.toThrow(STREAM_STORAGE_FULL_MESSAGE);
  });

  it('names a refusal Cloudflare words as one about storage, though the reading is down', async () => {
    configure();
    cloudflare({
      create: { status: 413, body: '{"errors":[{"message":"Storage capacity exceeded"}]}' },
      usage: 'down',
    });

    await expect(new CloudflareStreamService().createDirectUpload(uploadInput)).rejects.toMatchObject({
      code: 'STREAM_STORAGE_FULL',
    });
  });

  it('leaves any other refusal as the plain one it was', async () => {
    configure();
    cloudflare({
      create: { status: 429, body: 'Too many requests' },
      usage: { totalStorageMinutes: 400, totalStorageMinutesLimit: 1000, videoCount: 120 },
    });

    await expect(new CloudflareStreamService().createDirectUpload(uploadInput)).rejects.toMatchObject({
      code: 'STREAM_REQUEST_FAILED',
      status: 502,
    });
  });

  it('reads the plan and says how full it is', async () => {
    configure();
    const fetchMock = cloudflare({
      create: { status: 201 },
      usage: { totalStorageMinutes: 925, totalStorageMinutesLimit: 1000, videoCount: 340 },
    });

    await expect(new CloudflareStreamService().storageUsage()).resolves.toMatchObject({
      minutesStored: 925,
      minutesLimit: 1000,
      videoCount: 340,
      state: 'NEARLY_FULL',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.cloudflare.com/client/v4/accounts/acct-1/stream/storage-usage',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('asks Cloudflare once however many pages ask at once, and again only when the reading is old', async () => {
    configure();
    const fetchMock = cloudflare({
      create: { status: 201 },
      usage: { totalStorageMinutes: 400, totalStorageMinutesLimit: 1000, videoCount: 120 },
    });
    const service = new CloudflareStreamService();

    await Promise.all([service.storageUsage(), service.storageUsage(), service.storageUsage()]);
    await service.storageUsage();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000);
    await service.storageUsage();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('forgets a full reading once an upload link is made again, so the warning goes with the problem', async () => {
    configure();
    cloudflare({
      create: { status: 429 },
      usage: { totalStorageMinutes: 1003, totalStorageMinutesLimit: 1000, videoCount: 372 },
    });
    const service = new CloudflareStreamService();
    await expect(service.createDirectUpload(uploadInput)).rejects.toMatchObject({ code: 'STREAM_STORAGE_FULL' });
    expect((await service.storageUsage())?.state).toBe('FULL');

    // Storage added: the link is made, and the next reading is a new look.
    const afterAdding = cloudflare({
      create: { status: 201 },
      usage: { totalStorageMinutes: 1003, totalStorageMinutesLimit: 2000, videoCount: 372 },
    });
    await service.createDirectUpload(uploadInput);
    expect((await service.storageUsage())?.state).toBe('OK');
    expect(afterAdding.mock.calls.map(([url]) => url)).toEqual([
      'https://api.cloudflare.com/client/v4/accounts/acct-1/stream?direct_user=true',
      'https://api.cloudflare.com/client/v4/accounts/acct-1/stream/storage-usage',
    ]);
  });

  it('reads nothing, and asks nothing, where Stream is not configured', async () => {
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    const fetchMock = mockFetch({});
    await expect(new CloudflareStreamService().storageUsage()).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('letting go of upload placeholders that never got their video', () => {
  // 2026-12-04 14:18Z, the moment the plan filled.
  const NOW = Date.parse('2026-12-04T14:18:18Z');
  const LIST_URL_START = 'https://api.cloudflare.com/client/v4/accounts/acct-1/stream?';

  /** A pending placeholder as Cloudflare listed them on 2026-12-04. */
  function placeholder(index: number, overrides: Record<string, unknown> = {}) {
    return {
      uid: `uid-${index}`,
      created: `2026-12-03T21:58:${String(54 + (index % 6)).padStart(2, '0')}Z`,
      status: { state: 'pendingupload', errorReasonText: '' },
      readyToStream: false,
      duration: -1,
      maxDurationSeconds: 1800,
      meta: {
        inspectionid: '326288bd-ecd8-4764-a97c-6d81fd663864',
        areaid: `area-${index}`,
        name: `Room ${index}.mp4`,
        technicianid: 'tech-1',
      },
      ...overrides,
    };
  }

  /** Cloudflare: the list answers `listed`, every delete succeeds unless named in `refuse`. */
  function cloudflare(listed: unknown[], refuse: string[] = []) {
    const fetchMock = jest.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'DELETE') {
        const refused = refuse.some((uid) => url.endsWith(`/stream/${uid}`));
        return {
          ok: !refused,
          status: refused ? 500 : 200,
          headers: new Headers(),
          text: async () => (refused ? 'internal error' : ''),
          json: async () => ({}),
        };
      }
      if (url.endsWith('/stream/storage-usage'))
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => '',
          json: async () => ({ result: { totalStorageMinutes: 703, totalStorageMinutesLimit: 1000, videoCount: 362 } }),
        };
      return { ok: true, status: 200, headers: new Headers(), text: async () => '', json: async () => ({ result: listed }) };
    });
    global.fetch = fetchMock as never;
    return fetchMock;
  }

  const deleted = (fetchMock: jest.Mock) =>
    fetchMock.mock.calls
      .filter(([, init]) => (init as RequestInit).method === 'DELETE')
      .map(([url]) => String(url).split('/stream/')[1]);

  it('frees the 300 minutes the ten empty links of 2026-12-03 held, with one list request and one delete each', async () => {
    configure();
    const fetchMock = cloudflare(Array.from({ length: 10 }, (_, index) => placeholder(index)));

    const result = await new CloudflareStreamService().releaseNeverArrivedUploads(NOW);

    expect(result.released).toHaveLength(10);
    expect(result.failed).toBe(0);
    expect(result.released.reduce((sum, item) => sum + item.reservedMinutes, 0)).toBe(300);
    expect(result.released[0]).toMatchObject({
      streamUid: 'uid-0',
      inspectionId: '326288bd-ecd8-4764-a97c-6d81fd663864',
      areaId: 'area-0',
      name: 'Room 0.mp4',
    });
    expect(fetchMock).toHaveBeenCalledTimes(11);
    expect(deleted(fetchMock)).toEqual(Array.from({ length: 10 }, (_, index) => `uid-${index}`));
  });

  it('asks only for pending uploads made before three hours ago, at most fifty', async () => {
    configure();
    const fetchMock = cloudflare([]);

    await new CloudflareStreamService().releaseNeverArrivedUploads(NOW);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe('GET');
    expect(url.startsWith(LIST_URL_START)).toBe(true);
    const query = new URL(url).searchParams;
    expect(query.get('status')).toBe('pendingupload');
    expect(query.get('end')).toBe('2026-12-04T11:18:18.000Z');
    expect(query.get('limit')).toBe('50');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never deletes a video, whatever the list returned: only an empty placeholder of ours past three hours', async () => {
    configure();
    const fetchMock = cloudflare([
      // A room video: ready, with a duration. Evidence, never deleted.
      placeholder(1, { status: { state: 'ready' }, readyToStream: true, duration: 306 }),
      // Its bytes arrived and it is encoding.
      placeholder(2, { status: { state: 'inprogress' }, duration: -1 }),
      placeholder(3, { status: { state: 'queued' } }),
      // Pending, but with a duration, or already playable: kept.
      placeholder(4, { duration: 12 }),
      placeholder(5, { readyToStream: true }),
      // Not made by this app for an inspection.
      placeholder(6, { meta: { name: 'Something else.mp4' } }),
      placeholder(7, { meta: null }),
      // Made two hours and fifty-nine minutes ago: a phone may still be sending.
      placeholder(8, { created: new Date(NOW - (3 * 60 - 1) * 60_000).toISOString() }),
      placeholder(9, { created: 'not a date' }),
      placeholder(10, { uid: undefined }),
      // The one that goes.
      placeholder(11),
    ]);

    const result = await new CloudflareStreamService().releaseNeverArrivedUploads(NOW);

    expect(deleted(fetchMock)).toEqual(['uid-11']);
    expect(result.released.map((item) => item.streamUid)).toEqual(['uid-11']);
  });

  it('lets the rest go when one delete fails, and counts the failure for the next run', async () => {
    configure();
    const fetchMock = cloudflare([placeholder(1), placeholder(2), placeholder(3)], ['uid-2']);

    const result = await new CloudflareStreamService().releaseNeverArrivedUploads(NOW);

    expect(deleted(fetchMock)).toEqual(['uid-1', 'uid-2', 'uid-3']);
    expect(result.released.map((item) => item.streamUid)).toEqual(['uid-1', 'uid-3']);
    expect(result.failed).toBe(1);
  });

  it('takes a new storage reading after letting placeholders go, so the console stops saying full', async () => {
    configure();
    const service = new CloudflareStreamService();
    const fetchMock = cloudflare([placeholder(1)]);
    await service.storageUsage();
    await service.releaseNeverArrivedUploads(NOW);
    await service.storageUsage();

    const readings = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/stream/storage-usage'));
    expect(readings).toHaveLength(2);
  });

  it('keeps the reading when nothing was let go', async () => {
    configure();
    const service = new CloudflareStreamService();
    const fetchMock = cloudflare([]);
    await service.storageUsage();
    await service.releaseNeverArrivedUploads(NOW);
    await service.storageUsage();

    const readings = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/stream/storage-usage'));
    expect(readings).toHaveLength(1);
  });

  it('asks nothing where Stream is not configured', async () => {
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    const fetchMock = mockFetch({});

    await expect(new CloudflareStreamService().releaseNeverArrivedUploads(NOW)).resolves.toEqual({
      listed: 0,
      released: [],
      failed: 0,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
