export const MAC_USE_MARGIN_MS = 1500;
export const PRESENCE_ACTIVE_MS = 10_000;
export const PRESENCE_IDLE_MS = 15_000;
export const PRESENCE_AWAY_MS = 20_000;
export const PRESENCE_ERROR_MS = 30_000;

export const macUsedSincePhone = (
  macIdleSeconds: number,
  phoneUsedAt: number,
  now = Date.now(),
) => now - macIdleSeconds * 1000 > phoneUsedAt + MAC_USE_MARGIN_MS;

export function nextPresenceCheckMs(
  macIdleSeconds: number | null,
  failed = false,
): number {
  if (failed || macIdleSeconds === null) return PRESENCE_ERROR_MS;
  if (macIdleSeconds < 120) return PRESENCE_ACTIVE_MS;
  if (macIdleSeconds < 600) return PRESENCE_IDLE_MS;
  return PRESENCE_AWAY_MS;
}
