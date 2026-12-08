export const sessionStorage = {
  getItem: async (key: string) => globalThis.localStorage?.getItem(key) ?? null,
  setItem: async (key: string, value: string) => globalThis.localStorage?.setItem(key, value),
  removeItem: async (key: string) => globalThis.localStorage?.removeItem(key),
  /** Whether a write would be taken right now. See `session-storage.native`: only an iPhone's keychain ever refuses. */
  takesWrites: async () => true,
};
