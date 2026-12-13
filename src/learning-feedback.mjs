import crypto from 'node:crypto';

/**
 * Four-in-One Non-Parametric Self-Learning & Sleep Consolidation Engine
 *
 * 1. Reflexion Mistake Ledger:
 *    - Captures outbound gate violations, owner corrections, and failed actions so personas avoid repeat mistakes.
 * 2. Hypothesis Cards + Proper Brier Scoring:
 *    - Personas record falsifiable hypotheses with predicted probability p in [0, 1] and verify-by deadline.
 *    - Settling against binary ground truth y in {0, 1} computes Brier score = (p - y)^2 and rolling Skill Score.
 * 3. Memory Decay:
 *    - Softly decays `decay_score` on stale non-owner knowledge entries (never hard-deletes).
 * 4. Sleep Consolidation Deferral Ledger:
 *    - Runs nightly memory consolidation when idle; automatically defers if the owner is actively chatting
 *      with the persona within `activeChatWindowMs` so conversations are never interrupted mid-flow.
 */

const SLEEP_DEFERRAL_KEY = 'sleep_consolidation_deferrals';

// ---- 1. Reflexion Mistake Ledger ----

export function recordReflexion(
  db,
  { personaId, channel = 'companion', triggerCode = 'general', mistake, correction, severity = 'medium' },
) {
  const safeMistake = String(mistake || '').trim().slice(0, 600);
  const safeCorrection = String(correction || '').trim().slice(0, 600);
  if (!safeMistake || !safeCorrection) throw new Error('mistake and correction are required');
  const safeSev = ['high', 'medium', 'low'].includes(severity) ? severity : 'medium';
  const now = Date.now();
  const res = db.sqlite
    .prepare(
      `INSERT INTO reflexion_notes(persona_id, channel, trigger_code, mistake, correction, severity, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(String(personaId), String(channel), String(triggerCode).slice(0, 64), safeMistake, safeCorrection, safeSev, now);

  return {
    id: Number(res.lastInsertRowid),
    personaId: String(personaId),
    channel,
    triggerCode,
    mistake: safeMistake,
    correction: safeCorrection,
    severity: safeSev,
    createdAt: now,
  };
}

export function listReflexionNotes(db, { personaId = null, limit = 20 } = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
  const rows = personaId
    ? db.sqlite
        .prepare('SELECT * FROM reflexion_notes WHERE persona_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(String(personaId), safeLimit)
    : db.sqlite.prepare('SELECT * FROM reflexion_notes ORDER BY created_at DESC LIMIT ?').all(safeLimit);

  return rows.map((r) => ({
    id: r.id,
    personaId: r.persona_id,
    channel: r.channel,
    triggerCode: r.trigger_code,
    mistake: r.mistake,
    correction: r.correction,
    severity: r.severity,
    createdAt: r.created_at,
  }));
}

// ---- 2. Hypothesis Cards + Brier Proper Scoring ----

function hydrateHypothesis(row) {
  if (!row) return null;
  return {
    id: row.id,
    personaId: row.persona_id,
    statement: row.statement,
    domain: row.domain,
    predictedProb: Number(row.predicted_prob),
    verifyBy: row.verify_by,
    status: row.status,
    actualOutcome: row.actual_outcome === null ? null : Boolean(row.actual_outcome),
    brierScore: row.brier_score === null ? null : Number(row.brier_score),
    resolutionNote: row.resolution_note,
    createdAt: row.created_at,
    settledAt: row.settled_at || null,
  };
}

export function createHypothesisCard(
  db,
  { personaId, statement, domain = 'general', predictedProb = 0.5, verifyBy = null, horizonHours = 24 },
) {
  const safeStmt = String(statement || '').trim().slice(0, 600);
  if (!safeStmt) throw new Error('Hypothesis statement is required');
  const p = Math.max(0.01, Math.min(0.99, Number(predictedProb)));
  if (!Number.isFinite(p)) throw new Error('predictedProb must be a finite number in (0, 1)');
  const now = Date.now();
  const due = Number(verifyBy) > 0 ? Number(verifyBy) : now + Math.max(1, Number(horizonHours) || 24) * 3600_000;
  const id = `hyp_${crypto.randomBytes(5).toString('hex')}`;

  db.sqlite
    .prepare(
      `INSERT INTO hypothesis_cards(
        id, persona_id, statement, domain, predicted_prob, verify_by, status, resolution_note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'open', '', ?)`,
    )
    .run(id, String(personaId), safeStmt, String(domain || 'general').slice(0, 48), p, Math.round(due), now);

  return hydrateHypothesis(db.sqlite.prepare('SELECT * FROM hypothesis_cards WHERE id = ?').get(id));
}

export function settleHypothesisCard(db, { id, actualOutcome, resolutionNote = '' }) {
  const row = db.sqlite.prepare('SELECT * FROM hypothesis_cards WHERE id = ?').get(String(id));
  if (!row) throw new Error(`Hypothesis "${id}" not found`);
  if (row.status !== 'open') throw new Error(`Hypothesis "${id}" is already ${row.status}`);

  const y = actualOutcome ? 1 : 0;
  const p = Number(row.predicted_prob);
  const brier = Number(((p - y) ** 2).toFixed(4));
  const now = Date.now();

  db.sqlite
    .prepare(
      `UPDATE hypothesis_cards SET status = 'settled', actual_outcome = ?, brier_score = ?, resolution_note = ?, settled_at = ?
       WHERE id = ?`,
    )
    .run(y, brier, String(resolutionNote || '').trim().slice(0, 600), now, row.id);

  return hydrateHypothesis(db.sqlite.prepare('SELECT * FROM hypothesis_cards WHERE id = ?').get(row.id));
}

export function listHypothesisCards(db, { personaId = null, status = null, limit = 50 } = {}) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const clauses = [];
  const params = [];
  if (personaId) {
    clauses.push('persona_id = ?');
    params.push(String(personaId));
  }
  if (status) {
    clauses.push('status = ?');
    params.push(String(status));
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  params.push(safeLimit);
  return db.sqlite
    .prepare(`SELECT * FROM hypothesis_cards ${where} ORDER BY created_at DESC LIMIT ?`)
    .all(...params)
    .map(hydrateHypothesis);
}

export function summarizeCalibration(db, { personaId = null, windowSize = 20 } = {}) {
  const settled = listHypothesisCards(db, { personaId, status: 'settled', limit: windowSize });
  if (!settled.length) {
    return { count: 0, meanBrier: null, brierSkillScore: null };
  }
  const meanBrier = settled.reduce((acc, h) => acc + Number(h.brierScore || 0), 0) / settled.length;
  // Compare against uniform 0.5 baseline (Brier = 0.25)
  const skill = 1 - meanBrier / 0.25;
  return {
    count: settled.length,
    meanBrier: Number(meanBrier.toFixed(4)),
    brierSkillScore: Number(skill.toFixed(4)),
  };
}

// ---- 3. Soft Memory Decay ----

export function runMemoryDecay(db, { now = Date.now(), halfLifeDays = 30, minScore = 0.2 } = {}) {
  const rows = db.sqlite
    .prepare("SELECT id, authority_level, updated_at, decay_score FROM knowledge_entries WHERE status = 'active'")
    .all();
  const halfLifeMs = Math.max(1, Number(halfLifeDays) || 30) * 86_400_000;
  let updated = 0;

  const stmt = db.sqlite.prepare('UPDATE knowledge_entries SET decay_score = ? WHERE id = ?');
  for (const r of rows) {
    // Owner-direct authoritative facts stay anchored at 1.0
    if (r.authority_level === 'owner_direct') continue;
    const ageMs = Math.max(0, now - Number(r.updated_at || now));
    const decayed = Math.max(minScore, Number(Math.pow(0.5, ageMs / halfLifeMs).toFixed(4)));
    if (Math.abs(decayed - Number(r.decay_score ?? 1)) >= 0.001) {
      stmt.run(decayed, r.id);
      updated++;
    }
  }
  return { scanned: rows.length, updated };
}

// ---- 4. Sleep Consolidation Anti-Interrupt Deferral Ledger ----

export function evaluateSleepConsolidation(
  db,
  { personaId, now = Date.now(), activeChatWindowMs = 15 * 60_000 } = {},
) {
  const lastMsg = db.sqlite
    .prepare("SELECT created_at FROM messages WHERE persona_id = ? AND channel = 'companion' ORDER BY created_at DESC LIMIT 1")
    .get(String(personaId));

  const deferrals = db.getSetting(SLEEP_DEFERRAL_KEY, {});
  const map = deferrals && typeof deferrals === 'object' ? { ...deferrals } : {};

  if (lastMsg && now - Number(lastMsg.created_at) < activeChatWindowMs) {
    const deferredUntil = now + activeChatWindowMs;
    map[personaId] = {
      deferredAt: now,
      deferredUntil,
      reason: 'owner_chat_active',
    };
    db.setSetting(SLEEP_DEFERRAL_KEY, map);
    return { action: 'defer', personaId, deferredUntil, reason: 'owner_chat_active' };
  }

  delete map[personaId];
  db.setSetting(SLEEP_DEFERRAL_KEY, map);
  const decay = runMemoryDecay(db, { now });
  return { action: 'consolidate', personaId, decay };
}
