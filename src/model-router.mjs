/**
 * Zero-Token Three-Tier Model Router & Expiry-Aware Quota Pacer
 *
 * Deterministic math only (0 tokens, <1ms):
 *   - Three tiers: `fast` (N2 cerebellum / classification), `balanced` (N1 daily), `strong` (complex planning)
 *   - Exploration quota ladder:
 *       < 60%:  normal cadence
 *       60-79%: peak non-urgent intervals stretched 2x (valley unchanged)
 *       80-99%: pause peak non-urgent autonomous work & small talk
 *       100%:   halt autonomous exploration completely
 *   - Owner VIP channel is NEVER throttled by autonomous exploration quotas.
 */

export const QUOTA_STATE_KEY = 'exploration_quota_state';

export const DEFAULT_QUOTA_STATE = Object.freeze({
  dailyLimitTokens: 200_000,
  usedTodayTokens: 0,
  dayKey: '',
  poolRemainingTokens: 2_000_000,
  poolExpiresAt: null,
});

function todayKey(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getQuotaState(db, { now = new Date() } = {}) {
  const saved = db.getSetting(QUOTA_STATE_KEY, null);
  const dk = todayKey(now);
  const base = { ...DEFAULT_QUOTA_STATE, ...(saved && typeof saved === 'object' ? saved : {}) };
  if (base.dayKey !== dk) {
    base.dayKey = dk;
    base.usedTodayTokens = 0;
  }
  return base;
}

export function recordTokenUsage(db, { tokens = 0, lane = 'autonomous', now = new Date() } = {}) {
  const state = getQuotaState(db, { now });
  const delta = Math.max(0, Math.round(Number(tokens) || 0));
  if (lane !== 'owner_vip') {
    state.usedTodayTokens += delta;
  }
  if (Number.isFinite(Number(state.poolRemainingTokens))) {
    state.poolRemainingTokens = Math.max(0, Number(state.poolRemainingTokens) - delta);
  }
  db.setSetting(QUOTA_STATE_KEY, state);
  return state;
}

/**
 * Expiry-aware daily release target: spreads remaining pool evenly over days until expiry.
 */
export function computeDailyReleaseTarget(state, { now = new Date() } = {}) {
  const baseLimit = Math.max(1000, Number(state.dailyLimitTokens) || DEFAULT_QUOTA_STATE.dailyLimitTokens);
  if (!state.poolExpiresAt) return baseLimit;
  const expiresMs = new Date(state.poolExpiresAt).getTime();
  if (!Number.isFinite(expiresMs)) return baseLimit;
  const daysLeft = Math.max(1, Math.ceil((expiresMs - now.getTime()) / 86_400_000));
  const paced = Math.floor(Math.max(0, Number(state.poolRemainingTokens) || 0) / daysLeft);
  return Math.max(1000, Math.min(baseLimit, paced || baseLimit));
}

export function evaluateQuotaThrottle(
  db,
  { lane = 'autonomous', phase = 'peak', priority = 'normal', now = new Date() } = {},
) {
  const state = getQuotaState(db, { now });
  const effectiveDailyCap = computeDailyReleaseTarget(state, { now });
  const ratio = effectiveDailyCap > 0 ? state.usedTodayTokens / effectiveDailyCap : 0;

  if (lane === 'owner_vip') {
    return { allowed: true, tier: 'vip', ratio: Number(ratio.toFixed(3)), intervalMultiplier: 1, effectiveDailyCap };
  }

  if (ratio >= 1.0) {
    return {
      allowed: priority === 'urgent',
      tier: 'exhausted_100',
      ratio: Number(ratio.toFixed(3)),
      intervalMultiplier: 4,
      effectiveDailyCap,
      reason: 'Daily exploration quota reached 100%',
    };
  }
  if (ratio >= 0.8) {
    const allowed = priority === 'urgent' || phase === 'valley';
    return {
      allowed,
      tier: 'high_80',
      ratio: Number(ratio.toFixed(3)),
      intervalMultiplier: phase === 'peak' ? 3 : 1,
      effectiveDailyCap,
      reason: allowed ? 'Allowed in valley/urgent under 80% ladder' : 'Paused peak non-urgent work (>=80% quota)',
    };
  }
  if (ratio >= 0.6) {
    return {
      allowed: true,
      tier: 'elevated_60',
      ratio: Number(ratio.toFixed(3)),
      intervalMultiplier: phase === 'peak' && priority !== 'urgent' ? 2 : 1,
      effectiveDailyCap,
      reason: 'Peak non-urgent intervals stretched 2x (>=60% quota)',
    };
  }
  return {
    allowed: true,
    tier: 'normal',
    ratio: Number(ratio.toFixed(3)),
    intervalMultiplier: 1,
    effectiveDailyCap,
  };
}

export function selectModelRoute(config, { purpose = 'chat', lane = 'owner_vip', quotaTier = 'normal' } = {}) {
  if (purpose === 'cerebellum' || purpose === 'classify' || purpose === 'summarize') {
    return { tier: 'n2', profile: config.n2, routeLabel: 'fast' };
  }
  if (lane !== 'owner_vip' && (quotaTier === 'high_80' || quotaTier === 'exhausted_100')) {
    return { tier: 'n2', profile: config.n2, routeLabel: 'downgraded_fast' };
  }
  return { tier: 'n1', profile: config.n1, routeLabel: purpose === 'planning' ? 'strong' : 'balanced' };
}
