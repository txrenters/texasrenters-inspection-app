/**
 * An iPhone's keychain, as far as the session depends on it.
 *
 * `expo-secure-store` in every test, in place of a plain map, because what
 * decides whether a technician stays signed in is exactly what a map leaves
 * out:
 *
 * - an item is made in a **class**, and the class says when it can be reached:
 *   "when unlocked" (the default) only on an unlocked phone, "after first
 *   unlock" behind the lock screen too, once the phone has been unlocked since
 *   it was switched on;
 * - writing to an item that exists changes its value and **never its class**.
 *   That is the installed module's own behaviour (`SecItemUpdate` with the
 *   value alone), read in `expo-secure-store/ios/SecureStoreModule.swift`;
 * - a refused read or write throws, and a refused delete says nothing at all
 *   -- the module does not look at what `SecItemDelete` answered.
 *
 * Unlocked unless a test says otherwise, so everything else behaves as it did
 * over the map.
 */

export const AFTER_FIRST_UNLOCK = 0;
export const AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY = 1;
export const ALWAYS = 2;
export const WHEN_PASSCODE_SET_THIS_DEVICE_ONLY = 3;
export const ALWAYS_THIS_DEVICE_ONLY = 4;
export const WHEN_UNLOCKED = 5;
export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 6;

type Phone = 'unlocked' | 'locked' | 'restarted';
interface Item {
  value: string;
  accessible: number;
}

const items = new Map<string, Item>();
let phone: Phone = 'unlocked';

const REFUSED = 'User interaction is not allowed.';

function reachable(accessible: number) {
  if (phone === 'unlocked') return true;
  if (accessible === ALWAYS || accessible === ALWAYS_THIS_DEVICE_ONLY) return true;
  // Behind the lock screen, but not on a phone switched on and never unlocked.
  return (
    phone === 'locked' &&
    (accessible === AFTER_FIRST_UNLOCK || accessible === AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY)
  );
}

export const keychain = {
  /** The screen locks: "when unlocked" items go out of reach. */
  lock() {
    phone = 'locked';
  },
  unlock() {
    phone = 'unlocked';
  },
  /** Switched off and on, and not unlocked since: nothing is in reach. */
  restart() {
    phone = 'restarted';
  },
  /** A phone the app has never run on. */
  wipe() {
    items.clear();
    phone = 'unlocked';
  },
  /** The class an item was made in, or undefined when there is no such item. */
  classOf(key: string) {
    return items.get(key)?.accessible;
  },
  /** What an item holds, whatever the phone's state: the test's own view. */
  peek(key: string) {
    return items.get(key)?.value ?? null;
  },
  keys() {
    return [...items.keys()].sort();
  },
};

export const fakeSecureStore = {
  AFTER_FIRST_UNLOCK,
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  ALWAYS,
  WHEN_PASSCODE_SET_THIS_DEVICE_ONLY,
  ALWAYS_THIS_DEVICE_ONLY,
  WHEN_UNLOCKED,
  WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  getItemAsync: jest.fn(async (key: string) => {
    const item = items.get(key);
    if (!item) return null;
    if (!reachable(item.accessible)) throw new Error(REFUSED);
    return item.value;
  }),
  setItemAsync: jest.fn(
    async (key: string, value: string, options?: { keychainAccessible?: number }) => {
      const existing = items.get(key);
      if (existing) {
        if (!reachable(existing.accessible)) throw new Error(REFUSED);
        existing.value = value;
        return;
      }
      const accessible = options?.keychainAccessible ?? WHEN_UNLOCKED;
      if (!reachable(accessible)) throw new Error(REFUSED);
      items.set(key, { value, accessible });
    },
  ),
  deleteItemAsync: jest.fn(async (key: string) => {
    const item = items.get(key);
    if (item && reachable(item.accessible)) items.delete(key);
  }),
};
