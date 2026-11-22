export const ACTIVE_WINDOW = 60_000;
export const BANNER_ACTIVE = 3_000;
export const ANALYTICS_ACTIVE = 45_000;
export const ANALYTICS_IDLE = 12 * 60_000;

export function consumptionTiming(lastActivity, now = Date.now()) {
  const active = now - lastActivity < ACTIVE_WINDOW;
  return { active, banner: active ? BANNER_ACTIVE : ANALYTICS_IDLE,
    analytics: active ? ANALYTICS_ACTIVE : ANALYTICS_IDLE };
}
