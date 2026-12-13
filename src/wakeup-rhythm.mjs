import crypto from 'node:crypto';

/**
 * Generic Autonomous Wakeup & Peak/Valley Daily Rhythm Engine
 *
 * Features:
 *  - Persona-agnostic one-shot and recurring alarms (`manage_schedule`)
 *  - Peak / Valley window detection (default valley 00:30-08:30, quiet hours 01:00-08:00)
 *  - Minimum alarm interval guardrail (default >= 10 minutes)
 *  - H3a Wake Ledger (ring buffer per persona, max 200) & Daily Wake Health telemetry
 *  - Configurable daily wake budget (peak/valley caps, urgent bypasses budget)
 *  - Reflections storage for nightly review loops
 */

export const WAKEUP_CONFIG_KEY = 'wakeup_rhythm_config';
export const WAKE_LEDGER_PREFIX = 'wake_ledger:';
export const WAKE_HEALTH_DAILY_KEY = 'wake_health_daily';

export const DEFAULT_WAKEUP_CONFIG = Object.freeze({
  minIntervalMinutes: 10,
  valleyWindow: { start: '00:30', end: '08:30' },
  quietWindow: { start: '01:00', end: '08:00' },
  maxWakeupsPerDay: { peak: 6, valley: 12 },
  urgentBypassesBudget: true,
  enforceDailyWakeBudget: true,
  wakeLedgerEnabled: true,
});

const WRITE_OP_WEIGHTS = Object.freeze({
  write_diary: 0.5,
  write_whisper: 0.5,
  add_knowledge: 1.0,
  post_board: 1.0,
  manage_schedule: 0.5,
});

function parseHm(hm, fallbackMinutes) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm || ''));
  if (!m) return fallbackMinutes;
  return Number(m[1]) * 60 + Number(m[2]);
}

function inTimeWindow(date, startHm, endHm) {
  const cur = date.getHours() * 60 + date.getMinutes();
  const s = parseHm(startHm, 0);
  const e = parseHm(endHm, 0);
  if (s <= e) return cur >= s && cur < e;
  return cur >= s || cur < e;
}

export function getWakeupConfig(db) {
  const saved = db.getSetting(WAKEUP_CONFIG_KEY, null);
  if (!saved || typeof saved !== 'object') return structuredClone(DEFAULT_WAKEUP_CONFIG);
  return {
    ...DEFAULT_WAKEUP_CONFIG,
    ...saved,
    valleyWindow: { ...DEFAULT_WAKEUP_CONFIG.valleyWindow, ...(saved.valleyWindow || {}) },
    quietWindow: { ...DEFAULT_WAKEUP_CONFIG.quietWindow, ...(saved.quietWindow || {}) },
    maxWakeupsPerDay: { ...DEFAULT_WAKEUP_CONFIG.maxWakeupsPerDay, ...(saved.maxWakeupsPerDay || {}) },
  };
}

export function saveWakeupConfig(db, patch = {}) {
  const next = {
    ...getWakeupConfig(db),
    ...patch,
    valleyWindow: { ...getWakeupConfig(db).valleyWindow, ...(patch.valleyWindow || {}) },
    quietWindow: { ...getWakeupConfig(db).quietWindow, ...(patch.quietWindow || {}) },
    maxWakeupsPerDay: { ...getWakeupConfig(db).maxWakeupsPerDay, ...(patch.maxWakeupsPerDay || {}) },
  };
  db.setSetting(WAKEUP_CONFIG_KEY, next);
  return next;
}

export function getRhythmPhase(db, now = new Date()) {
  const cfg = getWakeupConfig(db);
  const valley = inTimeWindow(now, cfg.valleyWindow.start, cfg.valleyWindow.end);
  const quiet = inTimeWindow(now, cfg.quietWindow.start, cfg.quietWindow.end);
  return { phase: valley ? 'valley' : 'peak', isValley: valley, isQuietHours: quiet };
}

function hydrateSchedule(row) {
  if (!row) return null;
  return {
    id: row.id,
    personaId: row.persona_id,
    kind: row.kind,
    title: row.title,
    wakeNote: row.wake_note,
    intentId: row.intent_id,
    goalId: row.goal_id,
    nextRunAt: row.next_run_at,
    intervalMinutes: row.interval_minutes,
    priority: row.priority,
    enabled: Boolean(row.enabled),
    lastRunAt: row.last_run_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function upsertSchedule(
  db,
  {
    id = null,
    personaId,
    kind = 'once',
    title = '',
    wakeNote = '',
    intentId = '',
    goalId = '',
    nextRunAt = null,
    delayMinutes = null,
    intervalMinutes = 0,
    priority = 'normal',
    enabled = true,
  },
) {
  const cfg = getWakeupConfig(db);
  const now = Date.now();
  const safeKind = kind === 'recurring' ? 'recurring' : 'once';
  const minMs = Math.max(1, Number(cfg.minIntervalMinutes) || 10) * 60_000;

  let computedNext = Number(nextRunAt);
  if (!Number.isFinite(computedNext) || computedNext <= 0) {
    const mins = Number(delayMinutes) > 0 ? Number(delayMinutes) : cfg.minIntervalMinutes;
    computedNext = now + Math.max(mins * 60_000, minMs);
  }
  const safeInterval =
    safeKind === 'recurring'
      ? Math.max(Number(cfg.minIntervalMinutes) || 10, Number(intervalMinutes) || 60)
      : 0;

  const schedId = id || `sched_${crypto.randomBytes(6).toString('hex')}`;
  const safePriority = ['urgent', 'normal', 'low'].includes(priority) ? priority : 'normal';

  db.sqlite
    .prepare(
      `INSERT INTO schedules(
        id, persona_id, kind, title, wake_note, intent_id, goal_id,
        next_run_at, interval_minutes, priority, enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        kind = excluded.kind,
        title = excluded.title,
        wake_note = excluded.wake_note,
        intent_id = excluded.intent_id,
        goal_id = excluded.goal_id,
        next_run_at = excluded.next_run_at,
        interval_minutes = excluded.interval_minutes,
        priority = excluded.priority,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at`,
    )
    .run(
      schedId,
      String(personaId),
      safeKind,
      String(title || '').trim().slice(0, 120),
      String(wakeNote || '').trim().slice(0, 500),
      String(intentId || '').trim().slice(0, 64),
      String(goalId || '').trim().slice(0, 64),
      Math.round(computedNext),
      safeInterval,
      safePriority,
      enabled ? 1 : 0,
      now,
      now,
    );

  return hydrateSchedule(db.sqlite.prepare('SELECT * FROM schedules WHERE id = ?').get(schedId));
}

export function listSchedules(db, { personaId = null, enabledOnly = false } = {}) {
  const clauses = [];
  const params = [];
  if (personaId) {
    clauses.push('persona_id = ?');
    params.push(String(personaId));
  }
  if (enabledOnly) clauses.push('enabled = 1');
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db.sqlite
    .prepare(`SELECT * FROM schedules ${where} ORDER BY next_run_at ASC`)
    .all(...params)
    .map(hydrateSchedule);
}

export function cancelSchedule(db, { id, personaId = null }) {
  if (personaId) {
    db.sqlite
      .prepare('UPDATE schedules SET enabled = 0, updated_at = ? WHERE id = ? AND persona_id = ?')
      .run(Date.now(), String(id), String(personaId));
  } else {
    db.sqlite.prepare('UPDATE schedules SET enabled = 0, updated_at = ? WHERE id = ?').run(Date.now(), String(id));
  }
  return { ok: true, id: String(id), enabled: false };
}

// ---- H3a Wake Ledger & Daily Budget ----

export function readWakeLedger(db, personaId, { limit = 50 } = {}) {
  const raw = db.getSetting(`${WAKE_LEDGER_PREFIX}${personaId}`, []);
  const list = Array.isArray(raw) ? raw : [];
  return list.slice(-Math.max(1, Math.min(200, Number(limit) || 50)));
}

export function deriveWakeVerdict({ writeActions = [], aborted = false, error = null } = {}) {
  if (aborted || error) return 'aborted';
  let weight = 0;
  for (const act of Array.isArray(writeActions) ? writeActions : []) {
    weight += WRITE_OP_WEIGHTS[act] ?? 1.0;
  }
  return weight >= 1.0 ? 'productive' : 'idle';
}

export function pushWakeLedger(db, personaId, entry) {
  const key = `${WAKE_LEDGER_PREFIX}${personaId}`;
  const list = readWakeLedger(db, personaId, { limit: 200 });
  const record = {
    at: Number(entry.at) || Date.now(),
    phase: entry.phase || 'peak',
    scheduleId: entry.scheduleId || '',
    priority: entry.priority || 'normal',
    verdict: entry.verdict || deriveWakeVerdict(entry),
    writeActions: Array.isArray(entry.writeActions) ? entry.writeActions : [],
    summary: String(entry.summary || '').slice(0, 240),
  };
  list.push(record);
  const trimmed = list.slice(-200);
  db.setSetting(key, trimmed);
  return record;
}

export function countTodayWakeups(db, personaId, { now = new Date() } = {}) {
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const entries = readWakeLedger(db, personaId, { limit: 200 }).filter((e) => Number(e.at) >= startOfDay);
  let peak = 0;
  let valley = 0;
  let productive = 0;
  for (const e of entries) {
    if (e.phase === 'valley') valley++;
    else peak++;
    if (e.verdict === 'productive') productive++;
  }
  return {
    total: entries.length,
    peak,
    valley,
    productive,
    idleRate: entries.length ? Number(((entries.length - productive) / entries.length).toFixed(2)) : 0,
  };
}

export function canWakeUnderBudget(db, personaId, { priority = 'normal', now = new Date() } = {}) {
  const cfg = getWakeupConfig(db);
  if (!cfg.enforceDailyWakeBudget) return { allowed: true, reason: 'budget_passive' };
  if (priority === 'urgent' && cfg.urgentBypassesBudget) return { allowed: true, reason: 'urgent_bypass' };

  const { phase } = getRhythmPhase(db, now);
  const counts = countTodayWakeups(db, personaId, { now });
  const cap = phase === 'valley' ? cfg.maxWakeupsPerDay.valley : cfg.maxWakeupsPerDay.peak;
  const used = phase === 'valley' ? counts.valley : counts.peak;
  if (used >= cap) {
    return { allowed: false, reason: `daily_${phase}_budget_reached`, used, cap, phase };
  }
  return { allowed: true, reason: 'within_budget', used, cap, phase };
}

export async function dispatchDueSchedules(db, { now = Date.now(), onWake } = {}) {
  const due = db.sqlite
    .prepare('SELECT * FROM schedules WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at ASC LIMIT 20')
    .all(Number(now))
    .map(hydrateSchedule);

  const results = [];
  for (const sched of due) {
    const budget = canWakeUnderBudget(db, sched.personaId, { priority: sched.priority, now: new Date(now) });
    const { phase } = getRhythmPhase(db, new Date(now));

    // Advance or disable schedule first so a crash never causes an infinite loop
    if (sched.kind === 'recurring' && sched.intervalMinutes > 0) {
      db.sqlite
        .prepare('UPDATE schedules SET last_run_at = ?, next_run_at = ?, updated_at = ? WHERE id = ?')
        .run(now, now + sched.intervalMinutes * 60_000, now, sched.id);
    } else {
      db.sqlite
        .prepare('UPDATE schedules SET last_run_at = ?, enabled = 0, updated_at = ? WHERE id = ?')
        .run(now, now, sched.id);
    }

    if (!budget.allowed) {
      pushWakeLedger(db, sched.personaId, {
        at: now,
        phase,
        scheduleId: sched.id,
        priority: sched.priority,
        verdict: 'skipped_budget',
        summary: `Skipped due to ${budget.reason} (${budget.used}/${budget.cap})`,
      });
      results.push({ scheduleId: sched.id, personaId: sched.personaId, skipped: true, reason: budget.reason });
      continue;
    }

    let outcome = { writeActions: [], summary: '', aborted: false };
    try {
      if (typeof onWake === 'function') {
        outcome = (await onWake(sched, { phase })) || outcome;
      }
    } catch (err) {
      outcome = { writeActions: [], summary: err.message, aborted: true, error: err.message };
    }

    const record = pushWakeLedger(db, sched.personaId, {
      at: now,
      phase,
      scheduleId: sched.id,
      priority: sched.priority,
      writeActions: outcome.writeActions,
      aborted: outcome.aborted,
      error: outcome.error,
      summary: outcome.summary,
    });
    results.push({ scheduleId: sched.id, personaId: sched.personaId, skipped: false, ledger: record });
  }
  return results;
}

// ---- Reflections ----

export function addReflection(db, { personaId, period = 'daily', summary, lessons = [], nextFocus = '' }) {
  const safeSummary = String(summary || '').trim().slice(0, 2000);
  if (!safeSummary) throw new Error('Reflection summary is required');
  const now = Date.now();
  const res = db.sqlite
    .prepare(
      `INSERT INTO reflections(persona_id, period, summary, lessons_json, next_focus, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      String(personaId),
      String(period || 'daily').slice(0, 32),
      safeSummary,
      JSON.stringify(Array.isArray(lessons) ? lessons.slice(0, 12) : []),
      String(nextFocus || '').trim().slice(0, 500),
      now,
    );
  return {
    id: Number(res.lastInsertRowid),
    personaId: String(personaId),
    period,
    summary: safeSummary,
    lessons: Array.isArray(lessons) ? lessons.slice(0, 12) : [],
    nextFocus: String(nextFocus || '').trim().slice(0, 500),
    createdAt: now,
  };
}

export function listReflections(db, { personaId = null, limit = 20 } = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
  const rows = personaId
    ? db.sqlite
        .prepare('SELECT * FROM reflections WHERE persona_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(String(personaId), safeLimit)
    : db.sqlite.prepare('SELECT * FROM reflections ORDER BY created_at DESC LIMIT ?').all(safeLimit);
  return rows.map((r) => ({
    id: r.id,
    personaId: r.persona_id,
    period: r.period,
    summary: r.summary,
    lessons: (() => {
      try {
        return JSON.parse(r.lessons_json);
      } catch {
        return [];
      }
    })(),
    nextFocus: r.next_focus,
    createdAt: r.created_at,
  }));
}
