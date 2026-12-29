import { PlixClient, PlixError, transcriptLines } from '../src/integrations/plix/plix.client';
import { getPlixConfig, plixFor, type PlixConfig } from '../src/integrations/plix/plix.config';

/**
 * Every call to Plix (2026-12-30): where the key goes, what is made of the
 * answers Plix documents, and what the office is told when it refuses. Nobody
 * here is real, and `fetch` is a stub.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const KEY = 'plix_sk_test_not_a_key';
const config: PlixConfig = { apiKey: KEY, organizationId: ORG, liveDailyMinutes: 120, liveViewMinutes: 10 };

const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });

const device = (over: Record<string, unknown> = {}) => ({
  deviceId: 'dev-1',
  name: 'Camera_01',
  deviceVersion: null,
  siteId: null,
  siteName: null,
  assignedPersonnel: [{ personnelId: 'p-1', name: 'Alex_Rivera', orgName: null, role: null }],
  active: true,
  online: true,
  shiftActive: true,
  isRecording: false,
  isCharging: false,
  batteryLevel: 81.6,
  lastSeenAt: '2026-12-29T18:00:00.000Z',
  lastShiftAt: null,
  lastRecordingAt: null,
  aFieldAddedLater: { any: 'thing' },
  ...over,
});

describe('the Plix client', () => {
  const plix = new PlixClient();
  let calls: { url: string; init: RequestInit }[];
  let next: () => Response | Promise<Response>;

  beforeEach(() => {
    calls = [];
    next = () => answer({ items: [], nextToken: null });
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      calls.push({ url: String(url), init: init ?? {} });
      return next();
    });
    const { logger } = plix as unknown as { logger: { warn: (entry: unknown) => void } };
    jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const refusal = async (run: () => Promise<unknown>): Promise<PlixError> => {
    try {
      await run();
    } catch (error) {
      expect(error).toBeInstanceOf(PlixError);
      return error as PlixError;
    }
    throw new Error('It was not refused.');
  };

  it('sends the key in a header, to Plix’s own address, and follows it nowhere else', async () => {
    await plix.devices(config);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://beaver.plix.ai/v1/devices');
    expect(calls[0]!.url).not.toContain(KEY);
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect(calls[0]!.init.redirect).toBe('error');
  });

  it('reads a camera, with Plix’s underscores as spaces and a battery in whole percent', async () => {
    next = () => answer({ items: [device()], nextToken: null });
    expect(await plix.devices(config)).toEqual([
      expect.objectContaining({
        deviceId: 'dev-1',
        name: 'Camera 01',
        assignedPersonnel: [{ personnelId: 'p-1', name: 'Alex Rivera' }],
        batteryLevel: 82,
        lastSeenAt: new Date('2026-12-29T18:00:00.000Z'),
      }),
    ]);
  });

  it('leaves out one odd camera and keeps the rest', async () => {
    next = () => answer({ items: [{ name: 'no id' }, device({ deviceId: 'dev-2', assignedPersonnel: null, lastSeenAt: 'soon', batteryLevel: null })], nextToken: null });
    const cameras = await plix.devices(config);
    expect(cameras.map((camera) => camera.deviceId)).toEqual(['dev-2']);
    expect(cameras[0]).toMatchObject({ assignedPersonnel: [], lastSeenAt: null, batteryLevel: null });
  });

  it('refuses an answer that is not a list at all', async () => {
    next = () => answer({ hello: 'there' });
    expect((await refusal(() => plix.devices(config))).code).toBe('PLIX_UNEXPECTED_ANSWER');
  });

  it('asks for a day of recordings by its bounds, and for the next page by its token', async () => {
    const from = new Date('2026-12-29T06:00:00.000Z');
    const to = new Date('2026-12-30T06:00:00.000Z');
    next = () =>
      answer({
        items: [
          { id: 'r-1', deviceId: 'dev-1', recordingType: 'shift', title: null, timeRecorded: from.toISOString(), durationMs: 90_000, viewUrl: 'https://redisland.plix.ai/videos?filename=a' },
          { id: 'r-2', deviceId: 'dev-1', recordingType: 'shift', timeRecorded: from.toISOString(), durationMs: 0, viewUrl: 'https://plix.ai.example.com/a' },
        ],
        nextToken: 'more',
      });
    const page = await plix.recordings(config, { from, to, nextToken: 'page 2' });
    const asked = new URL(calls[0]!.url);
    expect(Object.fromEntries(asked.searchParams)).toEqual({ from: from.toISOString(), to: to.toISOString(), limit: '100', nextToken: 'page 2' });
    expect(page.nextToken).toBe('more');
    // A link that only looks like Plix's is not shown.
    expect(page.recordings.map((recording) => recording.viewUrl)).toEqual(['https://redisland.plix.ai/videos?filename=a', null]);
  });

  it('never hands on a video link that is not secure', async () => {
    next = () => answer({ id: 'r-1', videoUrl: 'http://files.example.com/a.mp4', transcriptUrl: null });
    expect((await refusal(() => plix.recordingLinks(config, 'r-1'))).code).toBe('PLIX_UNEXPECTED_ANSWER');
  });

  it('keeps a live view with what the player has done', async () => {
    next = () => answer({ sessionId: 's-1', deviceId: 'dev-1', streamUrl: null, keepaliveIntervalSeconds: 30, quota: { allowed: true } });
    const playback = { sequence: 3, playedMilliseconds: 61_000, state: 'playing' as const };
    expect(await plix.keepLive(config, 's-1', playback)).toEqual({ sessionId: 's-1', streamUrl: null, keepaliveIntervalSeconds: 30 });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ sessionId: 's-1', playback });
  });

  it.each([
    ['START_SHIFT', '/shift/start'],
    ['END_SHIFT', '/shift/stop'],
    ['START_RECORDING', '/recording/start'],
    ['STOP_RECORDING', '/recording/stop'],
  ] as const)('sends %s where Plix takes it', async (command, path) => {
    next = () => answer({ deviceId: 'dev-1', delivered: true });
    await plix.command(config, command, 'dev-1');
    expect(calls[0]!.url).toBe(`https://beaver.plix.ai/v1${path}`);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ deviceId: 'dev-1' });
  });

  it.each([
    [401, { error: 'invalid_token' }, 502, 'PLIX_KEY_REFUSED'],
    [401, {}, 502, 'PLIX_KEY_REFUSED'],
    [403, { error: 'insufficient_scope' }, 502, 'PLIX_NOT_ALLOWED'],
    [403, { error: 'livestream_disabled' }, 409, 'PLIX_LIVE_OFF'],
    [403, { error: 'quota_exceeded' }, 409, 'PLIX_LIVE_USED_UP'],
    [403, { error: 'remote_shift_disabled' }, 409, 'PLIX_SHIFTS_OFF'],
    [410, { error: 'session_expired' }, 410, 'LIVE_VIEW_OVER'],
    [502, { error: 'device_unreachable' }, 409, 'CAMERA_DID_NOT_ANSWER'],
    [500, 'Internal error', 409, 'CAMERA_DID_NOT_ANSWER'],
    [503, { error: 'service_busy' }, 503, 'PLIX_BUSY'],
    [418, { error: 'something_new' }, 502, 'PLIX_FAILED'],
  ])('turns Plix’s %s %j into %s %s', async (status, body, ours, code) => {
    next = () => answer(body, status);
    const error = await refusal(() => plix.startLive(config, 'dev-1'));
    expect([error.getStatus(), error.code]).toEqual([ours, code]);
  });

  /** The office, 2026-12-29: after a view that showed no picture, nine tries on two cameras were refused and the page could not say why. */
  it.each([
    [{ 'retry-after': '240' }, {}, 'Try again in 4 minutes.', 240],
    [{}, { retryAfterSeconds: 45 }, 'Try again in a minute.', 45],
    [{}, {}, 'Try again in a few minutes.', null],
  ])('says to wait when Plix holds the next view back after one that showed nothing (%j %j)', async (headers, body, words, seconds) => {
    next = () => answer({ error: 'playback_progress_required', ...body }, 409, headers as Record<string, string>);
    const error = await refusal(() => plix.startLive(config, 'dev-1'));
    expect(error).toMatchObject({ code: 'PLIX_LIVE_WAIT', retryAfterSeconds: seconds });
    expect([error.getStatus(), error.message.endsWith(words)]).toEqual([409, true]);
    expect(calls).toHaveLength(1);
  });

  it.each(['playback_progress_required', 'playback_reporting_required'])('takes %s while watching as the view being over', async (said) => {
    next = () => answer({ error: said }, 409);
    const error = await refusal(() => plix.keepLive(config, 's-1', { sequence: 2, playedMilliseconds: 0, state: 'loading' }));
    expect([error.getStatus(), error.code]).toEqual([410, 'LIVE_VIEW_OVER']);
  });

  it('writes down what Plix called a refusal, and neither its words nor whose camera or recording', async () => {
    const { logger } = plix as unknown as { logger: { warn: jest.Mock } };
    next = () => answer({ error: 'something_new', message: `Token ${KEY} may not watch dev-1` }, 418);
    await refusal(() => plix.startLive(config, 'dev-1'));
    await refusal(() => plix.recordingLinks(config, 'rec-77'));
    expect(logger.warn.mock.calls.map(([entry]) => entry)).toEqual([
      { event: 'plix_refused', path: '/livestream/start', status: 418, plixCode: 'something_new', retryAfterSeconds: null },
      { event: 'plix_refused', path: '/recordings/:id/download', status: 418, plixCode: 'something_new', retryAfterSeconds: null },
    ]);
    // The minute's reading says once that it failed, itself, not once a minute here.
    logger.warn.mockClear();
    await refusal(() => plix.devices(config));
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('never repeats Plix’s own words, which can carry what was sent', async () => {
    next = () => answer({ error: 'access_denied', message: `Token ${KEY} may not read dev-1` }, 403);
    const error = await refusal(() => plix.devices(config));
    expect(JSON.stringify([error.message, error.plixCode, error.getResponse()])).not.toContain(KEY);
  });

  it('says how long to wait when Plix has had enough, and does not ask again by itself', async () => {
    next = () => answer({ error: 'rate_limited' }, 429, { 'retry-after': '540' });
    const error = await refusal(() => plix.devices(config));
    expect(error).toMatchObject({ code: 'PLIX_BUSY', retryAfterSeconds: 540 });
    expect(error.message).toContain('9 minutes');
    expect(calls).toHaveLength(1);
  });

  it('says Plix did not answer when it cannot be reached', async () => {
    next = () => Promise.reject(new TypeError('fetch failed'));
    expect((await refusal(() => plix.devices(config))).code).toBe('PLIX_UNREACHABLE');
    expect((await refusal(() => plix.startLive(config, 'dev-1'))).code).toBe('PLIX_UNREACHABLE');
  });

  it('says it is the camera when Plix waits for it past our patience, and Plix for anything else', async () => {
    next = () => Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    expect((await refusal(() => plix.startLive(config, 'dev-1'))).code).toBe('CAMERA_DID_NOT_ANSWER');
    expect((await refusal(() => plix.devices(config))).code).toBe('PLIX_UNREACHABLE');
  });

  describe('what was said', () => {
    it('is read without the key', async () => {
      next = () => answer('WEBVTT\n\n00:12.000 --> 00:14.000\nHello');
      expect(await plix.transcript('https://files.example.com/a.vtt?sig=1')).toEqual([{ at: 12, text: 'Hello' }]);
      expect(calls[0]!.init.headers).toBeUndefined();
      expect(calls[0]!.init.redirect).toBe('error');
    });

    it.each(['http://files.example.com/a.vtt', 'https://127.0.0.1/a.vtt', 'https://[::1]/a.vtt', 'https://localhost/a.vtt', 'https://169.254.169.254/latest'])(
      'is never fetched from %s',
      async (url) => {
        await refusal(() => plix.transcript(url));
        expect(calls).toHaveLength(0);
      },
    );

    it('is given up on when the file is far too long', async () => {
      next = () => answer('x'.repeat(2_000_001));
      expect((await refusal(() => plix.transcript('https://files.example.com/a.vtt'))).code).toBe('PLIX_UNEXPECTED_ANSWER');
    });

    it('keeps the time and the words, and none of the markup', () => {
      const vtt = [
        'WEBVTT - made by a machine',
        '',
        'NOTE this is not speech',
        '',
        '1',
        '00:00:04.120 --> 00:00:06.000 align:start',
        '<v Alex>Good <b>morning</b>,',
        'is anybody home?',
        '',
        '01:02:03.500 --> 01:02:05.000',
        'Tom &amp; I &lt;both&gt;',
        '',
        '01:02:06.000 --> 01:02:07.000',
        '<i></i>',
      ].join('\r\n');
      expect(transcriptLines(vtt)).toEqual([
        { at: 4, text: 'Good morning, is anybody home?' },
        { at: 3_723, text: 'Tom & I <both>' },
      ]);
    });
  });
});

describe('whose key it is', () => {
  it('is off without both the key and the organization', () => {
    expect(getPlixConfig({})).toBeNull();
    expect(getPlixConfig({ PLIX_API_KEY: KEY })).toBeNull();
    expect(getPlixConfig({ PLIX_API_KEY: '  ', PLIX_ORGANIZATION_ID: ORG })).toBeNull();
  });

  it('gives one organization its cameras and nobody else', () => {
    const env = { PLIX_API_KEY: KEY, PLIX_ORGANIZATION_ID: ORG };
    expect(plixFor(ORG, env)).toMatchObject({ liveDailyMinutes: 120, liveViewMinutes: 10 });
    expect(plixFor('10000000-0000-4000-8000-000000000002', env)).toBeNull();
  });

  it('reads the office’s own limits, and falls back from one that is not a number', () => {
    const env = { PLIX_API_KEY: KEY, PLIX_ORGANIZATION_ID: ORG };
    expect(getPlixConfig({ ...env, PLIX_LIVE_DAILY_MINUTES: '45', PLIX_LIVE_VIEW_MINUTES: '5' })).toMatchObject({ liveDailyMinutes: 45, liveViewMinutes: 5 });
    expect(getPlixConfig({ ...env, PLIX_LIVE_DAILY_MINUTES: 'lots', PLIX_LIVE_VIEW_MINUTES: '-1' })).toMatchObject({ liveDailyMinutes: 120, liveViewMinutes: 10 });
  });
});
