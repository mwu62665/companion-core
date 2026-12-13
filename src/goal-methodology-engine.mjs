import crypto from 'node:crypto';
import { getPersona, updatePersona } from './persona-registry.mjs';

/**
 * Goal-Driven Living Plan & Versioned Methodology Engine
 *
 * 1. Goals (Living Plan):
 *    - Horizons: `daily` | `short_term` | `long_term`
 *    - Each goal carries concrete `acceptanceCriteria`, `stopLoss`, and `progressPct` (0-100)
 *    - Autonomous wakeups bind to a `goalId` so background runs stay purposeful
 *
 * 2. Versioned Methodology (Propose -> Review/Approve -> Apply -> Rollback):
 *    - Semantic versioning (`v1`, `v2`, `v3`...) decoupled from arbitrary saves
 *    - Full immutable revision history so any methodology upgrade can be rolled back cleanly
 *    - Proposal cooldown (default 60 min; `ownerExpress: true` bypasses cooldown)
 */

const VALID_HORIZONS = new Set(['daily', 'short_term', 'long_term']);
const VALID_GOAL_STATUSES = new Set(['active', 'completed', 'paused', 'abandoned']);
const PROPOSAL_COOLDOWN_MS = 60 * 60_000;

function hydrateGoal(row) {
  if (!row) return null;
  return {
    id: row.id,
    personaId: row.persona_id,
    horizon: row.horizon,
    title: row.title,
    description: row.description,
    acceptanceCriteria: row.acceptance_criteria,
    stopLoss: row.stop_loss,
    progressPct: Number(row.progress_pct) || 0,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function hydrateRevision(row) {
  if (!row) return null;
  return {
    id: row.id,
    personaId: row.persona_id,
    version: Number(row.version) || 1,
    content: row.content,
    reason: row.reason,
    status: row.status,
    reviewNote: row.review_note,
    createdAt: row.created_at,
    appliedAt: row.applied_at || null,
  };
}

export function createGoal(
  db,
  {
    id = null,
    personaId,
    horizon = 'daily',
    title,
    description = '',
    acceptanceCriteria = '',
    stopLoss = '',
  },
) {
  const safeTitle = String(title || '').trim().slice(0, 140);
  if (!safeTitle) throw new Error('Goal title is required');
  const now = Date.now();
  const goalId = id || `goal_${crypto.randomBytes(5).toString('hex')}`;
  const safeHorizon = VALID_HORIZONS.has(horizon) ? horizon : 'daily';

  db.sqlite
    .prepare(
      `INSERT INTO goals(
        id, persona_id, horizon, title, description, acceptance_criteria,
        stop_loss, progress_pct, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'active', ?, ?)`,
    )
    .run(
      goalId,
      String(personaId),
      safeHorizon,
      safeTitle,
      String(description || '').trim().slice(0, 1000),
      String(acceptanceCriteria || '').trim().slice(0, 500),
      String(stopLoss || '').trim().slice(0, 500),
      now,
      now,
    );
  return hydrateGoal(db.sqlite.prepare('SELECT * FROM goals WHERE id = ?').get(goalId));
}

export function updateGoal(db, goalId, patch = {}) {
  const row = db.sqlite.prepare('SELECT * FROM goals WHERE id = ?').get(String(goalId));
  if (!row) throw new Error(`Goal "${goalId}" not found`);
  const cur = hydrateGoal(row);

  const nextProgress =
    patch.progressPct !== undefined
      ? Math.max(0, Math.min(100, Math.round(Number(patch.progressPct) || 0)))
      : cur.progressPct;
  const nextStatus =
    patch.status && VALID_GOAL_STATUSES.has(patch.status)
      ? patch.status
      : nextProgress >= 100
        ? 'completed'
        : cur.status;

  db.sqlite
    .prepare(
      `UPDATE goals SET
        horizon = ?, title = ?, description = ?, acceptance_criteria = ?,
        stop_loss = ?, progress_pct = ?, status = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      patch.horizon && VALID_HORIZONS.has(patch.horizon) ? patch.horizon : cur.horizon,
      patch.title !== undefined ? String(patch.title).trim().slice(0, 140) : cur.title,
      patch.description !== undefined ? String(patch.description).trim().slice(0, 1000) : cur.description,
      patch.acceptanceCriteria !== undefined
        ? String(patch.acceptanceCriteria).trim().slice(0, 500)
        : cur.acceptanceCriteria,
      patch.stopLoss !== undefined ? String(patch.stopLoss).trim().slice(0, 500) : cur.stopLoss,
      nextProgress,
      nextStatus,
      Date.now(),
      cur.id,
    );

  return hydrateGoal(db.sqlite.prepare('SELECT * FROM goals WHERE id = ?').get(cur.id));
}

export function listGoals(db, { personaId = null, status = 'active', limit = 50 } = {}) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const clauses = [];
  const params = [];
  if (personaId) {
    clauses.push('persona_id = ?');
    params.push(String(personaId));
  }
  if (status && VALID_GOAL_STATUSES.has(status)) {
    clauses.push('status = ?');
    params.push(status);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  params.push(safeLimit);
  return db.sqlite
    .prepare(`SELECT * FROM goals ${where} ORDER BY updated_at DESC LIMIT ?`)
    .all(...params)
    .map(hydrateGoal);
}

// ---- Versioned Methodology ----

export function proposeMethodologyUpdate(
  db,
  { personaId, content, reason = '', ownerExpress = false, now = Date.now() },
) {
  const persona = getPersona(db, personaId);
  if (!persona) throw new Error(`Persona "${personaId}" not found`);

  const safeContent = String(content || '').trim().slice(0, 3000);
  if (!safeContent) throw new Error('Methodology content is required');

  if (!ownerExpress) {
    const latest = db.sqlite
      .prepare('SELECT created_at FROM methodology_revisions WHERE persona_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(persona.id);
    if (latest && now - Number(latest.created_at) < PROPOSAL_COOLDOWN_MS) {
      const waitMin = Math.ceil((PROPOSAL_COOLDOWN_MS - (now - Number(latest.created_at))) / 60_000);
      throw new Error(`Methodology proposal cooldown active; try again in ${waitMin} min (or set ownerExpress=true)`);
    }
  }

  const nextVersion = Math.max(1, Number(persona.methodologyVersion || 1)) + 1;
  const res = db.sqlite
    .prepare(
      `INSERT INTO methodology_revisions(persona_id, version, content, reason, status, review_note, created_at)
       VALUES (?, ?, ?, ?, 'proposed', '', ?)`,
    )
    .run(persona.id, nextVersion, safeContent, String(reason || '').trim().slice(0, 500), now);

  return hydrateRevision(
    db.sqlite.prepare('SELECT * FROM methodology_revisions WHERE id = ?').get(Number(res.lastInsertRowid)),
  );
}

export function reviewMethodologyProposal(
  db,
  { revisionId, verdict = 'approve', reviewNote = '', mergedContent = null },
) {
  const row = db.sqlite.prepare('SELECT * FROM methodology_revisions WHERE id = ?').get(Number(revisionId));
  if (!row) throw new Error(`Methodology revision #${revisionId} not found`);
  const rev = hydrateRevision(row);
  if (rev.status !== 'proposed') {
    throw new Error(`Revision #${revisionId} is already ${rev.status}`);
  }

  const now = Date.now();
  const approved = String(verdict).toLowerCase() === 'approve';
  if (!approved) {
    db.sqlite
      .prepare("UPDATE methodology_revisions SET status = 'rejected', review_note = ? WHERE id = ?")
      .run(String(reviewNote || '').trim().slice(0, 500), rev.id);
    return hydrateRevision(db.sqlite.prepare('SELECT * FROM methodology_revisions WHERE id = ?').get(rev.id));
  }

  const persona = getPersona(db, rev.personaId);
  if (!persona) throw new Error(`Persona "${rev.personaId}" not found`);

  // Snapshot the outgoing active methodology as an archived revision if not already archived
  const hasSnapshot = db.sqlite
    .prepare("SELECT id FROM methodology_revisions WHERE persona_id = ? AND version = ? AND status IN ('active','archived')")
    .get(persona.id, persona.methodologyVersion);
  if (!hasSnapshot && persona.methodology) {
    db.sqlite
      .prepare(
        `INSERT INTO methodology_revisions(persona_id, version, content, reason, status, review_note, created_at, applied_at)
         VALUES (?, ?, ?, 'initial_snapshot', 'archived', '', ?, ?)`,
      )
      .run(persona.id, persona.methodologyVersion, persona.methodology, persona.createdAt, persona.createdAt);
  }

  // Mark previous active revision(s) as archived
  db.sqlite
    .prepare("UPDATE methodology_revisions SET status = 'archived' WHERE persona_id = ? AND status = 'active'")
    .run(persona.id);

  const finalContent =
    mergedContent !== null && String(mergedContent).trim()
      ? String(mergedContent).trim().slice(0, 3000)
      : rev.content;

  db.sqlite
    .prepare(
      "UPDATE methodology_revisions SET content = ?, status = 'active', review_note = ?, applied_at = ? WHERE id = ?",
    )
    .run(finalContent, String(reviewNote || '').trim().slice(0, 500), now, rev.id);

  updatePersona(db, persona.id, {
    methodology: finalContent,
    methodologyVersion: rev.version,
  });

  return hydrateRevision(db.sqlite.prepare('SELECT * FROM methodology_revisions WHERE id = ?').get(rev.id));
}

export function rollbackMethodology(db, { personaId, targetVersion }) {
  const persona = getPersona(db, personaId);
  if (!persona) throw new Error(`Persona "${personaId}" not found`);

  const target = db.sqlite
    .prepare('SELECT * FROM methodology_revisions WHERE persona_id = ? AND version = ? ORDER BY id DESC LIMIT 1')
    .get(persona.id, Number(targetVersion));
  if (!target) throw new Error(`Methodology version v${targetVersion} not found for "${persona.id}"`);

  db.sqlite
    .prepare("UPDATE methodology_revisions SET status = 'archived' WHERE persona_id = ? AND status = 'active'")
    .run(persona.id);
  db.sqlite
    .prepare("UPDATE methodology_revisions SET status = 'active', applied_at = ? WHERE id = ?")
    .run(Date.now(), target.id);

  updatePersona(db, persona.id, {
    methodology: target.content,
    methodologyVersion: Number(target.version),
  });

  return hydrateRevision(db.sqlite.prepare('SELECT * FROM methodology_revisions WHERE id = ?').get(target.id));
}

export function listMethodologyRevisions(db, { personaId, limit = 20 } = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
  return db.sqlite
    .prepare('SELECT * FROM methodology_revisions WHERE persona_id = ? ORDER BY version DESC, id DESC LIMIT ?')
    .all(String(personaId), safeLimit)
    .map(hydrateRevision);
}
