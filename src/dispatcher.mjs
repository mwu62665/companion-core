import crypto from 'node:crypto';
import { classifyChangeRisk } from './autonomy-gates.mjs';
import { evaluateQuotaThrottle } from './model-router.mjs';
import { getRhythmPhase } from './wakeup-rhythm.mjs';

/**
 * Dual-Lane Async Foreman Dispatcher (Second Native Brain Signal: `dispatch_foreman`)
 *
 * Design principles:
 *  - Dual lanes:
 *      1. `owner_vip`:  owner-initiated tasks, highest priority, never throttled by exploration quota.
 *      2. `autonomous`: background persona tasks, governed by peak/valley rhythm & 60/80/100% quota ladder.
 *  - Dual modes (physical boundary):
 *      1. `business`:   domain/research/tool tasks (cannot touch core codebase).
 *      2. `system_evo`: code/config self-evolution tasks (checked by deterministic T1/T2/T3 classifier +
 *                       global `evo_write_mutex` so only 1 evolution task mutates the workspace at a time).
 *  - Human-in-the-loop checkpoint (`awaiting_owner_input`):
 *      Tasks needing CAPTCHA, confirmation, or credentials pause cleanly and resume when the owner replies.
 */

const EXTERNAL_CHANNELS = new Set(['group', 'public', 'stranger', 'external']);
const EVO_MUTEX_KEY = 'evo_write_mutex';

export const FOREMAN_TOOL_DEFINITION = Object.freeze({
  type: 'function',
  function: {
    name: 'dispatch_foreman',
    description:
      'Queue an asynchronous background task to the Foreman execution pool (supports owner_vip and autonomous lanes, plus human-in-the-loop checkpoints). Never available on external/public channels.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short task title.' },
        instruction: { type: 'string', description: 'Concrete execution instructions and acceptance criteria.' },
        mode: { type: 'string', enum: ['business', 'system_evo'], description: 'Execution sandbox mode.' },
        goal_id: { type: 'string', description: 'Optional Living Plan goal id this task advances.' },
        target_paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Required when mode=system_evo for deterministic T1/T2/T3 risk classification.',
        },
        priority: { type: 'string', enum: ['urgent', 'normal', 'low'] },
      },
      required: ['title', 'instruction'],
    },
  },
});

function hydrateTask(row) {
  if (!row) return null;
  return {
    id: row.id,
    personaId: row.persona_id,
    lane: row.lane,
    mode: row.mode,
    title: row.title,
    instruction: row.instruction,
    goalId: row.goal_id,
    status: row.status,
    checkpointPrompt: row.checkpoint_prompt,
    ownerInput: row.owner_input,
    resultSummary: row.result_summary,
    errorText: row.error_text,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function enqueueForemanTask(
  db,
  {
    personaId,
    channel = 'companion',
    lane = 'autonomous',
    mode = 'business',
    title,
    instruction,
    goalId = '',
    targetPaths = [],
    priority = 'normal',
  },
) {
  if (EXTERNAL_CHANNELS.has(String(channel || '').toLowerCase())) {
    throw new Error('dispatch_foreman is strictly disabled on external/public channels');
  }
  const safeTitle = String(title || '').trim().slice(0, 140);
  const safeInstr = String(instruction || '').trim().slice(0, 4000);
  if (!safeTitle || !safeInstr) throw new Error('Task title and instruction are required');

  const safeLane = lane === 'owner_vip' ? 'owner_vip' : 'autonomous';
  const safeMode = mode === 'system_evo' ? 'system_evo' : 'business';

  // Quota check for autonomous lane
  if (safeLane === 'autonomous') {
    const { phase } = getRhythmPhase(db);
    const throttle = evaluateQuotaThrottle(db, { lane: safeLane, phase, priority });
    if (!throttle.allowed) {
      throw new Error(`Foreman autonomous lane throttled: ${throttle.reason}`);
    }
  }

  // Deterministic T1/T2/T3 risk check for system_evo mode
  let initialStatus = 'queued';
  let checkpointPrompt = '';
  if (safeMode === 'system_evo') {
    const risk = classifyChangeRisk({ targetPaths, summaryText: `${safeTitle} ${safeInstr}` });
    if (risk.needsOwner) {
      initialStatus = 'awaiting_owner_input';
      checkpointPrompt = `T3 constitutional guard triggered (${risk.reasons.join(', ')}). Owner approval required before execution.`;
    }
  }

  const now = Date.now();
  const id = `task_${crypto.randomBytes(6).toString('hex')}`;
  db.sqlite
    .prepare(
      `INSERT INTO foreman_tasks(
        id, persona_id, lane, mode, title, instruction, goal_id, status,
        checkpoint_prompt, owner_input, result_summary, error_text, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '', ?, ?)`,
    )
    .run(
      id,
      String(personaId),
      safeLane,
      safeMode,
      safeTitle,
      safeInstr,
      String(goalId || '').trim().slice(0, 64),
      initialStatus,
      checkpointPrompt,
      now,
      now,
    );

  return hydrateTask(db.sqlite.prepare('SELECT * FROM foreman_tasks WHERE id = ?').get(id));
}

export function listForemanTasks(db, { personaId = null, status = null, limit = 50 } = {}) {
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
    .prepare(
      `SELECT * FROM foreman_tasks ${where}
       ORDER BY CASE lane WHEN 'owner_vip' THEN 0 ELSE 1 END, created_at DESC LIMIT ?`,
    )
    .all(...params)
    .map(hydrateTask);
}

/**
 * Pause a running task and ask the owner for input (e.g., CAPTCHA, confirmation, credentials).
 */
export function pauseTaskForOwnerInput(db, { taskId, checkpointPrompt }) {
  const row = db.sqlite.prepare('SELECT * FROM foreman_tasks WHERE id = ?').get(String(taskId));
  if (!row) throw new Error(`Task "${taskId}" not found`);
  db.sqlite
    .prepare("UPDATE foreman_tasks SET status = 'awaiting_owner_input', checkpoint_prompt = ?, updated_at = ? WHERE id = ?")
    .run(String(checkpointPrompt || 'Owner input required').slice(0, 600), Date.now(), row.id);
  return hydrateTask(db.sqlite.prepare('SELECT * FROM foreman_tasks WHERE id = ?').get(row.id));
}

/**
 * Resume a paused task when the owner supplies input (moves back to `queued` with `owner_input` attached).
 */
export function resumeTaskWithOwnerInput(db, { taskId, ownerInput }) {
  const row = db.sqlite.prepare('SELECT * FROM foreman_tasks WHERE id = ?').get(String(taskId));
  if (!row) throw new Error(`Task "${taskId}" not found`);
  if (row.status !== 'awaiting_owner_input') {
    throw new Error(`Task "${taskId}" is not awaiting owner input (status=${row.status})`);
  }
  db.sqlite
    .prepare("UPDATE foreman_tasks SET status = 'queued', owner_input = ?, updated_at = ? WHERE id = ?")
    .run(String(ownerInput || '').trim().slice(0, 2000), Date.now(), row.id);
  return hydrateTask(db.sqlite.prepare('SELECT * FROM foreman_tasks WHERE id = ?').get(row.id));
}

/**
 * Consume the next queued task (owner_vip strictly prioritized over autonomous).
 * Enforces `evo_write_mutex` so only 1 `system_evo` task executes at a time.
 */
export async function processNextForemanTask(db, { executor }) {
  const next = db.sqlite
    .prepare(
      `SELECT * FROM foreman_tasks WHERE status = 'queued'
       ORDER BY CASE lane WHEN 'owner_vip' THEN 0 ELSE 1 END, created_at ASC LIMIT 1`,
    )
    .get();
  if (!next) return null;
  const task = hydrateTask(next);

  if (task.mode === 'system_evo') {
    const lock = db.getSetting(EVO_MUTEX_KEY, null);
    if (lock && lock.taskId && lock.taskId !== task.id && Date.now() - Number(lock.at || 0) < 15 * 60_000) {
      return { skipped: true, reason: 'evo_write_mutex_busy', heldBy: lock.taskId, taskId: task.id };
    }
    db.setSetting(EVO_MUTEX_KEY, { taskId: task.id, at: Date.now() });
  }

  db.sqlite.prepare("UPDATE foreman_tasks SET status = 'running', updated_at = ? WHERE id = ?").run(Date.now(), task.id);

  try {
    const out = typeof executor === 'function' ? await executor(task) : { status: 'completed', summary: 'Executed' };
    if (out?.status === 'awaiting_owner_input') {
      return pauseTaskForOwnerInput(db, { taskId: task.id, checkpointPrompt: out.checkpointPrompt });
    }
    db.sqlite
      .prepare("UPDATE foreman_tasks SET status = 'completed', result_summary = ?, updated_at = ? WHERE id = ?")
      .run(String(out?.summary || 'Completed').slice(0, 2000), Date.now(), task.id);
    return hydrateTask(db.sqlite.prepare('SELECT * FROM foreman_tasks WHERE id = ?').get(task.id));
  } catch (err) {
    db.sqlite
      .prepare("UPDATE foreman_tasks SET status = 'failed', error_text = ?, updated_at = ? WHERE id = ?")
      .run(String(err?.message || err).slice(0, 1000), Date.now(), task.id);
    return hydrateTask(db.sqlite.prepare('SELECT * FROM foreman_tasks WHERE id = ?').get(task.id));
  } finally {
    if (task.mode === 'system_evo') {
      db.setSetting(EVO_MUTEX_KEY, null);
    }
  }
}
