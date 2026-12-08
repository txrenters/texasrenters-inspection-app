(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { hostUri: '192.168.1.24:8082' } },
}));

// A keychain with a lock, rather than a map: see `fake-keychain`. Unlocked at
// the start of every test, so one that locks it cannot leave it so for the next.
jest.mock('expo-secure-store', () => jest.requireActual('./fake-keychain').fakeSecureStore);
beforeEach(() => {
  jest.requireActual('./fake-keychain').keychain.unlock();
});

const mockSQLiteValues = new Map<string, string>();
const mockSQLiteStorage = {
  getItem: jest.fn(async (key: string) => mockSQLiteValues.get(key) ?? null),
  setItem: jest.fn(async (key: string, value: string) => {
    mockSQLiteValues.set(key, value);
  }),
  removeItem: jest.fn(async (key: string) => {
    mockSQLiteValues.delete(key);
  }),
  getItemSync: jest.fn((key: string) => mockSQLiteValues.get(key) ?? null),
  setItemSync: jest.fn((key: string, value: string) => {
    mockSQLiteValues.set(key, value);
  }),
};
jest.mock('expo-sqlite/kv-store', () => ({
  __esModule: true,
  AsyncStorage: mockSQLiteStorage,
  Storage: mockSQLiteStorage,
  default: mockSQLiteStorage,
}));

// Expo's fetch is a native module. The uploader uses it for binary chunks;
// here it is the global fetch, so a test's `global.fetch = jest.fn()` drives it.
jest.mock('expo/fetch', () => ({
  fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

