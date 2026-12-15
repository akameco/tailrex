export const MAC_USE_MARGIN_MS = 1500;

export const macUsedSincePhone = (macIdleSeconds: number, phoneUsedAt: number, now = Date.now()) =>
  now - macIdleSeconds * 1000 > phoneUsedAt + MAC_USE_MARGIN_MS;
