export const MOMENTUM_FRICTION = 0.94;
export const MOMENTUM_START_VELOCITY = 0.18;
export const MOMENTUM_MIN_VELOCITY = 0.08;
export const MOMENTUM_MAX_VELOCITY = 4.5;
export const MOMENTUM_STALE_MS = 80;

export const clampVelocity = (v: number): number =>
  Math.max(-MOMENTUM_MAX_VELOCITY, Math.min(MOMENTUM_MAX_VELOCITY, v));

export function sampleVelocity(
  prevVelocity: number,
  deltaPx: number,
  dtMs: number,
): number {
  if (dtMs <= 0) return prevVelocity;
  const instant = deltaPx / Math.max(1, dtMs);
  return clampVelocity(prevVelocity * 0.55 + instant * 0.45);
}

export function shouldStartMomentum(
  velocityPxPerMs: number,
  idleMs: number,
): boolean {
  return (
    idleMs <= MOMENTUM_STALE_MS &&
    Math.abs(velocityPxPerMs) >= MOMENTUM_START_VELOCITY
  );
}

export function stepMomentum(
  velocityPxPerMs: number,
  dtMs: number,
): { deltaPx: number; nextVelocity: number; done: boolean } {
  const clampedDt = Math.min(50, Math.max(1, dtMs));
  const decay = Math.pow(MOMENTUM_FRICTION, clampedDt / 16.667);
  const nextVelocity = velocityPxPerMs * decay;
  const deltaPx = (velocityPxPerMs + nextVelocity) * 0.5 * clampedDt;
  return {
    deltaPx,
    nextVelocity,
    done: Math.abs(nextVelocity) < MOMENTUM_MIN_VELOCITY,
  };
}
