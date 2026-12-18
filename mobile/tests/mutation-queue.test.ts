import {
  QUEUE_ENTRY_MAX_ATTEMPTS,
  drainQueue,
  enqueueMutation,
  readQueue,
  recordAttempt,
  removeMutation,
} from '../src/storage/mutation-queue';

// Prefixed `mock` so jest permits the hoisted factory below to reference it.
const mockStore = new Map<string, string>();

jest.mock('../src/storage/demo-storage', () => ({
  demoStorage: {
    getItem: async (key: string) => mockStore.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      mockStore.set(key, value);
    },
    removeItem: async (key: string) => {
      mockStore.delete(key);
    },
  },
}));

beforeEach(() => mockStore.clear());

const note = (id: string, text: string) => ({ id, kind: 'room-note', payload: { text } });

describe('mutation queue', () => {
  it('keeps only the last write for a target', async () => {
    // Two edits to the same note should send the final value once. Correct
    // only because every queued write sets a value rather than appending one.
    await enqueueMutation(note('room-1', 'first'));
    await enqueueMutation(note('room-1', 'second'));
    const queue = await readQueue();

    expect(queue).toHaveLength(1);
    expect(queue[0]!.payload).toEqual({ text: 'second' });
  });

  it('keeps writes for different targets apart', async () => {
    await enqueueMutation(note('room-1', 'kitchen'));
    await enqueueMutation(note('room-2', 'garage'));
    expect(await readQueue()).toHaveLength(2);
  });

  it('sends oldest first and clears what went out', async () => {
    await enqueueMutation(note('room-1', 'first'));
    await enqueueMutation(note('room-2', 'second'));
    const sent: string[] = [];

    const result = await drainQueue(async (entry) => {
      sent.push(entry.id);
    });

    expect(sent).toEqual(['room-1', 'room-2']);
    expect(result).toEqual({ sent: 2, remaining: 0 });
    expect(await readQueue()).toHaveLength(0);
  });

  it('stops at the first failure instead of burning the rest', async () => {
    // A send usually fails because the network went away again. Working
    // through the remaining entries only spends their attempts against a
    // connection that is already gone.
    await enqueueMutation(note('room-1', 'first'));
    await enqueueMutation(note('room-2', 'second'));
    const tried: string[] = [];

    const result = await drainQueue(async (entry) => {
      tried.push(entry.id);
      throw new Error('offline');
    });

    expect(tried).toEqual(['room-1']);
    expect(result).toEqual({ sent: 0, remaining: 2 });
    expect((await readQueue())[0]!.attempts).toBe(1);
  });

  it('drops an entry that has failed too many times', async () => {
    await enqueueMutation(note('room-1', 'first'));
    for (let attempt = 0; attempt < QUEUE_ENTRY_MAX_ATTEMPTS; attempt += 1) {
      await recordAttempt('room-1');
    }
    expect(await readQueue()).toHaveLength(0);
  });

  it('survives corrupt storage rather than refusing to start', async () => {
    // A technician cannot fix corrupt storage, and refusing to load is worse
    // than losing entries that could not have been sent anyway.
    mockStore.set('texasrenters-mutation-queue-v1', 'not json');
    expect(await readQueue()).toEqual([]);

    mockStore.set('texasrenters-mutation-queue-v1', JSON.stringify([{ nonsense: true }]));
    expect(await readQueue()).toEqual([]);
  });

  it('removes a single entry without disturbing the rest', async () => {
    await enqueueMutation(note('room-1', 'first'));
    await enqueueMutation(note('room-2', 'second'));
    await removeMutation('room-1');

    const queue = await readQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0]!.id).toBe('room-2');
  });
});

/**
 * What the drain lets go of without sending (2026-12-02): told to the caller,
 * so a refused Start job or Submit Evidence is written down and reported
 * instead of vanishing.
 */
describe('mutation queue, entries let go of', () => {
  const refusal = new Error('refused');
  const offline = new Error('offline');
  const isRetryable = (error: unknown) => error === offline;

  it('tells the caller about a refused entry before it goes, and carries on', async () => {
    await enqueueMutation(note('room-1', 'first'));
    await enqueueMutation(note('room-2', 'second'));
    const dropped: { id: string; because: string; stillQueued: boolean }[] = [];

    const result = await drainQueue(
      async (entry) => {
        if (entry.id === 'room-1') throw refusal;
      },
      isRetryable,
      undefined,
      async (entry, error, because) => {
        expect(error).toBe(refusal);
        dropped.push({ id: entry.id, because, stillQueued: (await readQueue()).some((kept) => kept.id === entry.id) });
      },
    );

    expect(dropped).toEqual([{ id: 'room-1', because: 'refused', stillQueued: true }]);
    expect(result).toEqual({ sent: 1, remaining: 0 });
  });

  it('tells the caller once an entry runs out of attempts, and not before', async () => {
    await enqueueMutation(note('room-1', 'first'));
    const dropped: string[] = [];

    for (let attempt = 0; attempt < QUEUE_ENTRY_MAX_ATTEMPTS; attempt += 1) {
      expect(dropped).toEqual([]);
      await drainQueue(
        async () => {
          throw offline;
        },
        isRetryable,
        undefined,
        (entry, _error, because) => {
          dropped.push(`${entry.id}:${because}`);
        },
      );
    }

    expect(dropped).toEqual(['room-1:gave-up']);
    expect(await readQueue()).toEqual([]);
  });

  it('does not count a copy saved again while the last attempt was out', async () => {
    await enqueueMutation(note('room-1', 'first'));
    for (let attempt = 0; attempt < QUEUE_ENTRY_MAX_ATTEMPTS - 1; attempt += 1) await recordAttempt('room-1');
    const dropped: string[] = [];

    await drainQueue(
      async () => {
        // The technician edits the note again while this copy is being sent.
        await enqueueMutation(note('room-1', 'second'));
        throw offline;
      },
      isRetryable,
      undefined,
      (entry) => {
        dropped.push(entry.id);
      },
    );

    expect(dropped).toEqual([]);
    expect(await readQueue()).toEqual([expect.objectContaining({ id: 'room-1', payload: { text: 'second' } })]);
  });

  it('never lets a failing note stop the rest of the queue', async () => {
    await enqueueMutation(note('room-1', 'first'));
    await enqueueMutation(note('room-2', 'second'));
    const sent: string[] = [];

    const result = await drainQueue(
      async (entry) => {
        if (entry.id === 'room-1') throw refusal;
        sent.push(entry.id);
      },
      isRetryable,
      undefined,
      async () => {
        throw new Error('storage full');
      },
    );

    expect(sent).toEqual(['room-2']);
    expect(result).toEqual({ sent: 1, remaining: 0 });
  });
});

describe('mutation queue, a sign-in that was not taken', () => {
  class SignedOut extends Error {}
  const isSignedOut = (error: unknown) => error instanceof SignedOut;

  it('stops, and keeps every entry with its attempts as they were', async () => {
    // Read as a refusal, one expired sign-in dropped the whole queue: every
    // entry behind the first met the same answer and went the same way.
    await enqueueMutation(note('room-1', 'kitchen'));
    await enqueueMutation(note('room-2', 'garage'));
    await enqueueMutation(note('room-3', 'attic'));
    const tried: string[] = [];
    const dropped: string[] = [];

    const result = await drainQueue(
      async (entry) => {
        tried.push(entry.id);
        throw new SignedOut();
      },
      // Not a connection failure, so without the fourth answer it is a refusal.
      () => false,
      () => false,
      (entry) => void dropped.push(entry.id),
      isSignedOut,
    );

    // Asked once, not once an entry: the answer is the same for all of them.
    expect(tried).toEqual(['room-1']);
    expect(dropped).toEqual([]);
    expect(result).toEqual({ sent: 0, remaining: 3 });
    expect((await readQueue()).map((entry) => [entry.id, entry.attempts])).toEqual([
      ['room-1', 0],
      ['room-2', 0],
      ['room-3', 0],
    ]);
  });

  it('keeps what was already sent as sent, and the rest for after signing in', async () => {
    await enqueueMutation(note('room-1', 'kitchen'));
    await enqueueMutation(note('room-2', 'garage'));
    let signedIn = true;
    const send = async () => {
      if (!signedIn) throw new SignedOut();
      // The sign-in runs out between the first send and the second.
      signedIn = false;
    };

    expect(await drainQueue(send, () => false, () => false, () => undefined, isSignedOut)).toEqual({ sent: 1, remaining: 1 });

    signedIn = true;
    expect(await drainQueue(send, () => false, () => false, () => undefined, isSignedOut)).toEqual({ sent: 1, remaining: 0 });
  });

  it('still drops a real refusal, which is about the entry', async () => {
    await enqueueMutation(note('room-1', 'kitchen'));
    const dropped: string[] = [];

    await drainQueue(
      async () => {
        throw new Error('That area is gone.');
      },
      () => false,
      () => false,
      (entry) => void dropped.push(entry.id),
      isSignedOut,
    );

    expect(dropped).toEqual(['room-1']);
    expect(await readQueue()).toEqual([]);
  });
});
