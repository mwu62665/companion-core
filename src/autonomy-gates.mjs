/**
 * Deterministic T1/T2/T3 Risk Classifier, Constitutional Redline Lock, and Canary Rollback Hook
 *
 * Never trusts an LLM's self-reported risk tier.
 * Any change touching database schemas, auth, privacy boundaries, outbound safety gates,
 * or this guard module itself is deterministically forced to T3 (`NEEDS_OWNER`).
 */

export const T3_LOCKED_PATH_PATTERNS = Object.freeze([
  /(?:^|\/)src\/db\.mjs$/i,
  /(?:^|\/)src\/auth[^/]*\.mjs$/i,
  /(?:^|\/)src\/outbound-gate\.mjs$/i,
  /(?:^|\/)src\/autonomy-gates\.mjs$/i,
  /(?:^|\/)src\/assembler\.mjs$/i,
  /(?:^|\/)\.env/i,
  /package\.json$/i,
]);

const T3_RISK_KEYWORDS = /\b(?:DROP\s+TABLE|ALTER\s+TABLE|intimate|auth|password|token|secret|bypass|disable\s+gate|rollback\s+guard)\b/i;
const T2_PATH_PATTERNS = [/(?:^|\/)src\/.+\.mjs$/i, /(?:^|\/)web\/.+\.(?:html|mjs|css)$/i];

/**
 * Deterministically classify proposed code/config changes into T1 / T2 / T3.
 */
export function classifyChangeRisk({ targetPaths = [], summaryText = '', selfReportedTier = 'T1' } = {}) {
  const paths = (Array.isArray(targetPaths) ? targetPaths : [targetPaths])
    .map((p) => String(p || '').replace(/\\/g, '/').trim())
    .filter(Boolean);
  const text = String(summaryText || '');

  const matchedRedlines = [];
  for (const p of paths) {
    for (const re of T3_LOCKED_PATH_PATTERNS) {
      if (re.test(p)) matchedRedlines.push(`locked_path:${p}`);
    }
  }
  if (T3_RISK_KEYWORDS.test(text)) {
    matchedRedlines.push('sensitive_keyword_in_summary');
  }

  if (matchedRedlines.length > 0) {
    return {
      tier: 'T3',
      needsOwner: true,
      autoExecutable: false,
      reasons: matchedRedlines,
      overrodeSelfReport: selfReportedTier !== 'T3',
    };
  }

  const touchesCode = paths.some((p) => T2_PATH_PATTERNS.some((re) => re.test(p)));
  if (touchesCode) {
    return {
      tier: 'T2',
      needsOwner: false,
      autoExecutable: true,
      reasons: ['modifies_runtime_source'],
      overrodeSelfReport: selfReportedTier === 'T1',
    };
  }

  return {
    tier: 'T1',
    needsOwner: false,
    autoExecutable: true,
    reasons: ['docs_tests_or_non_critical_config'],
    overrodeSelfReport: false,
  };
}

/**
 * Canary health verifier with deterministic automatic rollback callback.
 */
export async function runCanaryWithRollback({ applyFn, healthCheckFn, rollbackFn }) {
  if (typeof applyFn !== 'function' || typeof healthCheckFn !== 'function' || typeof rollbackFn !== 'function') {
    throw new Error('applyFn, healthCheckFn, and rollbackFn are required');
  }
  let applied;
  try {
    applied = await applyFn();
    const health = await healthCheckFn(applied);
    if (health && health.ok) {
      return { ok: true, rolledBack: false, applied, health };
    }
    const rb = await rollbackFn({ reason: health?.error || 'canary_health_failed', applied });
    return { ok: false, rolledBack: true, applied, health, rollback: rb };
  } catch (err) {
    const rb = await rollbackFn({ reason: err?.message || 'apply_or_check_threw', applied });
    return { ok: false, rolledBack: true, error: err?.message || String(err), rollback: rb };
  }
}
