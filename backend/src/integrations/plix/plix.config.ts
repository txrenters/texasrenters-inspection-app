/**
 * The office's Plix account (2026-12-30), from the server's environment.
 *
 * The key opens live video and sound of the technicians, so where it may be
 * sent is written here and not in a setting: a mistyped or tampered address
 * must never receive it. And it is one company's key, so it says whose --
 * every other organization on this server has no cameras.
 */
export interface PlixConfig {
  apiKey: string;
  organizationId: string;
  /** Live view a day, for the whole office. */
  liveDailyMinutes: number;
  /** One view, before it asks whether anybody is still watching. */
  liveViewMinutes: number;
}

export const PLIX_API = 'https://beaver.plix.ai/v1';

const minutes = (value: string | undefined, fallback: number, max: number) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback;
};

/** Null until the server has both the key and the organization it belongs to. */
export function getPlixConfig(env: NodeJS.ProcessEnv = process.env): PlixConfig | null {
  const apiKey = env.PLIX_API_KEY?.trim();
  const organizationId = env.PLIX_ORGANIZATION_ID?.trim();
  if (!apiKey || !organizationId) return null;
  return {
    apiKey,
    organizationId,
    liveDailyMinutes: minutes(env.PLIX_LIVE_DAILY_MINUTES, 120, 1_440),
    liveViewMinutes: minutes(env.PLIX_LIVE_VIEW_MINUTES, 10, 60),
  };
}

/** The account, for the organization it belongs to and for no other. */
export function plixFor(organizationId: string, env: NodeJS.ProcessEnv = process.env): PlixConfig | null {
  const config = getPlixConfig(env);
  return config?.organizationId === organizationId ? config : null;
}
