import * as SecureStore from 'expo-secure-store';
import SQLiteStorage from 'expo-sqlite/kv-store';
import { Platform } from 'react-native';

// A session holds access and refresh tokens, so it belongs in the device
// keychain/keystore, not plaintext SQLite. SecureStore values are
// limited to ~2 KB on some platforms, and a serialized session exceeds that,
// so values are split across numbered chunks with a chunk-count marker.
const CHUNK_SIZE = 1800;

/**
 * Where an iPhone keeps the session: readable and writable behind the lock
 * screen (2026-12-09).
 *
 * It was kept in the keychain's default class, "when unlocked", which a locked
 * iPhone can neither read nor write. The app keeps running behind the lock
 * screen to record location, and renewing a session there was forbidden,
 * because the renewed token could not be saved. So a technician's phone sent
 * its positions for as long as the token it was locked with stayed good --
 * an hour -- and then held them until the app was next on screen. Production,
 * 2026-11-24 to 2026-12-04: on busy days a third to a half of a technician's
 * positions reached the office map 1.5 to 2 hours late, and every technician's
 * phone is an iPhone.
 *
 * "After first unlock" is the class Apple provides for exactly this: an app
 * that works in the background. The item is still encrypted on the phone, and
 * "this device only" keeps it out of backups and off any other phone. What is
 * given up is that it can be read while the phone is locked, once it has been
 * unlocked since it was last switched on -- by this app, which is the point,
 * and by somebody able to break into a locked, running phone.
 *
 * iOS only. Android's keystore has always been usable behind the lock screen,
 * and nothing about where it keeps the session changes.
 */
const BEHIND_THE_LOCK: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

/** One value's items in the keychain: `<base>.chunks`, `<base>.0`, `<base>.1`... */
interface Place {
  base: string;
  options?: SecureStore.SecureStoreOptions;
}

function sanitize(key: string) {
  return key.replace(/[^A-Za-z0-9._-]/g, '_');
}

/** Where a value was kept before, and still is on Android: the default class. */
const whenUnlocked = (key: string): Place => ({ base: sanitize(key) });

/**
 * Where an iPhone keeps it now.
 *
 * New names, because the class of a keychain item is fixed when it is made:
 * the installed module writes to an existing item by updating its value only
 * (`SecItemUpdate`), so writing the old names with a new class would have
 * changed nothing and said nothing.
 */
const behindTheLock = (key: string): Place => ({
  base: `${sanitize(key)}.afu`,
  options: BEHIND_THE_LOCK,
});

/**
 * Says this value has been moved, or written or removed, in its new place.
 *
 * From then on the old place is never read again, whatever is still in it. An
 * old item that could not be deleted holds a refresh token the server retired
 * long ago, and offering that again reads as theft and ends every session on
 * the account. Kept for good, through sign-outs.
 */
const movedMark = (key: string) => `${sanitize(key)}.afu.moved`;

const PROBE = 'texasrenters.afu.probe';

/** How long one answer of the test write stands. */
const PROBE_STANDS_FOR_MS = 60_000;

const marker = (place: Place) => `${place.base}.chunks`;
const chunk = (place: Place, index: number) => `${place.base}.${index}`;

// The default class is asked for by passing no options at all, exactly as
// these calls were made before there was a second place.
const read = (name: string, options?: SecureStore.SecureStoreOptions) =>
  options ? SecureStore.getItemAsync(name, options) : SecureStore.getItemAsync(name);
const write = (name: string, value: string, options?: SecureStore.SecureStoreOptions) =>
  options ? SecureStore.setItemAsync(name, value, options) : SecureStore.setItemAsync(name, value);
const remove = (name: string, options?: SecureStore.SecureStoreOptions) =>
  options ? SecureStore.deleteItemAsync(name, options) : SecureStore.deleteItemAsync(name);

async function readChunks(place: Place) {
  const countRaw = await read(marker(place), place.options);
  const count = Number(countRaw);
  if (!countRaw || !Number.isInteger(count) || count < 1) return null;
  const parts = await Promise.all(
    Array.from({ length: count }, (_, index) => read(chunk(place, index), place.options)),
  );
  if (parts.some((part) => part === null)) return null;
  return parts.join('');
}

async function writeChunks(place: Place, value: string) {
  const previous = Number(await read(marker(place), place.options)) || 0;
  const parts: string[] = [];
  for (let offset = 0; offset < value.length; offset += CHUNK_SIZE)
    parts.push(value.slice(offset, offset + CHUNK_SIZE));
  for (const [index, part] of parts.entries()) await write(chunk(place, index), part, place.options);
  // Last, so a value half written for the first time reads as not there.
  await write(marker(place), String(parts.length), place.options);
  for (let index = parts.length; index < previous; index += 1)
    await remove(chunk(place, index), place.options);
}

async function removeChunks(place: Place) {
  const count = Number(await read(marker(place), place.options)) || 0;
  await remove(marker(place), place.options);
  for (let index = 0; index < count; index += 1) await remove(chunk(place, index), place.options);
}

/** Sessions written by builds that stored them in plaintext SQLite. */
async function legacyValue(key: string) {
  return SQLiteStorage.getItem(key);
}

/** Best effort: the old place answers only on an unlocked phone. */
async function clearOldPlace(key: string) {
  await removeChunks(whenUnlocked(key)).catch(() => undefined);
  await SQLiteStorage.removeItem(key).catch(() => undefined);
}

/**
 * An iPhone reading a value: its new place, and once only, the old one.
 *
 * The old place answers only on an unlocked phone. Read from a pocket before
 * the value has been moved, it refuses, and that is thrown on as it always
 * was: a read that failed is not "nothing stored", and `session.ts` must not
 * take it for one.
 */
async function readOnIphone(key: string) {
  const place = behindTheLock(key);
  const kept = await readChunks(place);
  if (kept !== null) return kept;
  if ((await read(movedMark(key), BEHIND_THE_LOCK)) !== null) return null;

  const old = (await readChunks(whenUnlocked(key))) ?? (await legacyValue(key));
  try {
    // Copied, read back, and only then is the old one let go of. A phone that
    // locks or an app that is killed part-way leaves the old place as it was,
    // and the next read starts again.
    if (old !== null) {
      await writeChunks(place, old);
      if ((await readChunks(place)) !== old) return old;
    }
    await write(movedMark(key), '1', BEHIND_THE_LOCK);
    await clearOldPlace(key);
  } catch {
    // The value is good and was read; where it lives can wait for next time.
  }
  return old;
}

let probe: { at: number; took: boolean } | null = null;

/** The test write under way, which everything asking meanwhile waits for. */
let probing: Promise<boolean> | null = null;

export const sessionStorage = {
  getItem: async (key: string) => {
    if (Platform.OS === 'ios') return readOnIphone(key);
    const secureValue = await readChunks(whenUnlocked(key));
    if (secureValue !== null) return secureValue;
    // Migrate sessions written by builds that stored them in plaintext SQLite.
    const legacy = await legacyValue(key);
    if (legacy === null) return null;
    await writeChunks(whenUnlocked(key), legacy);
    await SQLiteStorage.removeItem(key);
    return legacy;
  },
  setItem: async (key: string, value: string) => {
    if (Platform.OS !== 'ios') {
      await writeChunks(whenUnlocked(key), value);
      return;
    }
    // The mark first: what is being written replaces whatever the old place
    // holds, so from here it must never be read again.
    await write(movedMark(key), '1', BEHIND_THE_LOCK);
    await writeChunks(behindTheLock(key), value);
    await clearOldPlace(key);
  },
  removeItem: async (key: string) => {
    if (Platform.OS !== 'ios') {
      await Promise.all([removeChunks(whenUnlocked(key)), SQLiteStorage.removeItem(key)]);
      return;
    }
    await write(movedMark(key), '1', BEHIND_THE_LOCK);
    await removeChunks(behindTheLock(key));
    await clearOldPlace(key);
  },
  /**
   * Whether the keychain would take a write right now, on its own word.
   *
   * Asked before a session is renewed from behind the lock screen. Renewing
   * rotates the refresh token, and a renewed token that cannot be saved signs
   * the technician out at the next attempt, so "it should work" is not enough:
   * a small item is written to the same place, in the same class, and read
   * back. It refuses on a phone restarted and not yet unlocked, and whenever
   * else the keychain would refuse the session.
   *
   * One answer stands for a minute. A renewal that fails for want of signal is
   * asked for again with every position recorded, and each asking would
   * otherwise be a keychain write.
   *
   * And one write at a time: everything that asks while it is under way gets
   * its answer. Each asker wrote its own millisecond to the same item, so one
   * could read back another's and hear "no" (main's CI, 2026-12-10).
   */
  takesWrites: async (now = Date.now()) => {
    if (Platform.OS !== 'ios') return true;
    if (probe && now - probe.at >= 0 && now - probe.at < PROBE_STANDS_FOR_MS) return probe.took;
    if (probing) return probing;
    probing = (async () => {
      let took = false;
      try {
        const stamp = String(now);
        await write(PROBE, stamp, BEHIND_THE_LOCK);
        took = (await read(PROBE, BEHIND_THE_LOCK)) === stamp;
      } catch {
        took = false;
      }
      probe = { at: now, took };
      return took;
    })().finally(() => {
      probing = null;
    });
    return probing;
  },
};

/** Test seam: forget the last answer of the test write. */
export function resetSessionStorageProbe() {
  probe = null;
  probing = null;
}
