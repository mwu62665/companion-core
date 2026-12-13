import { getRhythmPhase } from './wakeup-rhythm.mjs';
import { getQuotaState, computeDailyReleaseTarget } from './model-router.mjs';

/**
 * Three-Layer Progressive Self-Architecture Vision Gateway
 *   - L0: Identity & capability boundary card (lightweight overview)
 *   - L1: On-demand module handbook (specific subsystem explanation)
 *   - L2: Sanitized live runtime telemetry (stats, rhythm phase, quota ratio; zero secrets/paths)
 *
 * Security invariant: ALWAYS tagged `internalOnly: true` and hard-blocked on external channels.
 */

const EXTERNAL_CHANNELS = new Set(['group', 'public', 'stranger', 'external']);

const L1_MODULES = Object.freeze({
  memory: 'SQLite WAL + CJK 2-gram FTS5 with strict one-way intimate room isolation and A-MEM authority-ranked soft superseding.',
  brain: 'N1 primary brain + N2 cerebellum split via dual native signals (`ask_cerebellum` sync + `dispatch_foreman` async).',
  goals: 'Living Plan (daily/short-term/long-term goals with acceptance criteria & stop-loss) + versioned methodology with review & rollback.',
  learning: 'Four-in-one non-parametric learning: Reflexion mistake ledger, A-MEM conflict superseding, Hypothesis cards with Brier scoring, and Trial->Active tool/skill promotion.',
  safety: '0ms dual-layer outbound gate, deterministic T1/T2/T3 risk classifier with constitutional locked paths, and canary rollback hook.',
  rhythm: 'Peak/valley autonomous wakeup scheduler, quiet hours, H3a wake ledger, exploration quota ladder (60%/80%/100%), and sleep consolidation deferral.',
});

export function querySelfArchitecture(db, { level = 'L0', moduleName = '', channel = 'companion' } = {}) {
  if (EXTERNAL_CHANNELS.has(String(channel || '').toLowerCase())) {
    return {
      ok: false,
      internalOnly: true,
      error: 'Self-architecture inspection is strictly blocked on external/public channels.',
    };
  }

  const lvl = String(level || 'L0').toUpperCase();
  if (lvl === 'L0') {
    return {
      ok: true,
      internalOnly: true,
      level: 'L0',
      summary:
        'You run on Companion Core (zero-dependency Node 24 + SQLite WAL/FTS5). You have dual native signals (sync cerebellum + async foreman), one-way intimate isolation, Living Plan goals, versioned methodology, and non-parametric learning loops.',
      availableL1Modules: Object.keys(L1_MODULES),
    };
  }

  if (lvl === 'L1') {
    const key = String(moduleName || '').trim().toLowerCase();
    if (!L1_MODULES[key]) {
      return {
        ok: true,
        internalOnly: true,
        level: 'L1',
        modules: L1_MODULES,
      };
    }
    return {
      ok: true,
      internalOnly: true,
      level: 'L1',
      module: key,
      description: L1_MODULES[key],
    };
  }

  if (lvl === 'L2') {
    const stats = db.getStats();
    const rhythm = getRhythmPhase(db);
    const quota = getQuotaState(db);
    const dailyCap = computeDailyReleaseTarget(quota);
    return {
      ok: true,
      internalOnly: true,
      level: 'L2',
      telemetry: {
        rhythm,
        stats,
        quotaUsageRatio: Number((quota.usedTodayTokens / Math.max(1, dailyCap)).toFixed(3)),
        uptimeSeconds: Math.round(process.uptime()),
      },
    };
  }

  return { ok: false, internalOnly: true, error: `Unknown self-arch level "${lvl}" (expected L0, L1, or L2)` };
}
