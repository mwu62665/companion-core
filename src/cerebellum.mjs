import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addKnowledge, searchKnowledge } from './knowledge-engine.mjs';
import { writeDiary, writeWhisper, shareWhisper } from './diary-engine.mjs';
import { postBoardNote, listBoardNotes } from './collab-board.mjs';
import {
  upsertSchedule,
  listSchedules,
  cancelSchedule,
  countTodayWakeups,
  getRhythmPhase,
  readWakeLedger,
} from './wakeup-rhythm.mjs';
import { listPersonas } from './persona-registry.mjs';
import { createGoal, listGoals, proposeMethodologyUpdate, updateGoal } from './goal-methodology-engine.mjs';
import { querySelfArchitecture } from './self-arch-gateway.mjs';
import { listSharedTools, readTopicSkill } from './skills-tools.mjs';
import { createHypothesisCard, listReflexionNotes } from './learning-feedback.mjs';
import { updateOwnerBondCard, upsertPeerImpression } from './relationship-cards.mjs';
import { FOREMAN_TOOL_DEFINITION } from './dispatcher.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SKILLS_DIR = path.resolve(__dirname, '../skills');

const EXTERNAL_CHANNELS = new Set(['group', 'public', 'stranger', 'external']);

export const CEREBELLUM_TOOL_DEFINITION = Object.freeze({
  type: 'function',
  function: {
    name: 'ask_cerebellum',
    description:
      'Synchronous cerebellum tool for memory search, tiered knowledge, progressive skill reading, self-architecture vision (L0/L1/L2), diary & whispers, Living Plan goals, versioned methodology proposals, hypothesis logging, relationship cards, autonomous schedules, and collaboration board.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'self_status',
            'system_arch',
            'recall_memory',
            'query_knowledge',
            'add_knowledge',
            'read_skill',
            'list_tools',
            'write_diary',
            'write_whisper',
            'share_whisper',
            'read_board',
            'post_board',
            'manage_schedule',
            'manage_goal',
            'propose_methodology',
            'log_hypothesis',
            'update_relationship',
          ],
          description: 'Action to execute via the cerebellum.',
        },
        query: { type: 'string' },
        title: { type: 'string' },
        content: { type: 'string' },
        layer: { type: 'string', enum: ['shared', 'domain', 'personal'] },
        authority_level: { type: 'string', enum: ['owner_direct', 'primary_evidence', 'verified_source', 'external_hearsay'] },
        supersede_id: { type: 'number' },
        level: { type: 'string', enum: ['L0', 'L1', 'L2'], description: 'Level for system_arch.' },
        module_name: { type: 'string', description: 'Module name for system_arch L1.' },
        skill_slug: { type: 'string', description: 'Skill folder slug for read_skill.' },
        target_id: { type: 'string' },
        schedule_op: { type: 'string', enum: ['list', 'create', 'cancel'] },
        schedule_id: { type: 'string' },
        kind: { type: 'string', enum: ['once', 'recurring'] },
        delay_minutes: { type: 'number' },
        interval_minutes: { type: 'number' },
        wake_note: { type: 'string' },
        priority: { type: 'string', enum: ['urgent', 'normal', 'low'] },
        whisper_id: { type: 'number' },
        goal_op: { type: 'string', enum: ['list', 'create', 'update'] },
        goal_id: { type: 'string' },
        horizon: { type: 'string', enum: ['daily', 'short_term', 'long_term'] },
        acceptance_criteria: { type: 'string' },
        stop_loss: { type: 'string' },
        progress_pct: { type: 'number' },
        reason: { type: 'string' },
        owner_express: { type: 'boolean' },
        predicted_prob: { type: 'number', description: 'Probability in (0,1) for log_hypothesis.' },
        horizon_hours: { type: 'number' },
        peer_key: { type: 'string', description: 'Peer key for update_relationship (omit to update owner bond).' },
        display_name: { type: 'string' },
      },
      required: ['action'],
    },
  },
});

const EXTERNAL_BLOCKED_ACTIONS = new Set([
  'system_arch',
  'write_whisper',
  'share_whisper',
  'post_board',
  'read_board',
  'manage_schedule',
  'manage_goal',
  'propose_methodology',
  'log_hypothesis',
  'update_relationship',
]);

/**
 * Dual Native Brain Signals:
 *   - Internal / owner channels: `ask_cerebellum` (sync) + `dispatch_foreman` (async)
 *   - External / public channels: restricted `ask_cerebellum` ONLY (`dispatch_foreman` physically stripped)
 */
export function getBrainToolsForChannel(channel = 'companion') {
  const isExternal = EXTERNAL_CHANNELS.has(String(channel || '').toLowerCase());
  if (!isExternal) return [CEREBELLUM_TOOL_DEFINITION, FOREMAN_TOOL_DEFINITION];
  const filtered = structuredClone(CEREBELLUM_TOOL_DEFINITION);
  filtered.function.parameters.properties.action.enum =
    filtered.function.parameters.properties.action.enum.filter((a) => !EXTERNAL_BLOCKED_ACTIONS.has(a));
  return [filtered];
}

export async function executeCerebellumAction(
  db,
  { persona, channel = 'companion', privacyScope = 'daily', args = {}, skillsDir = DEFAULT_SKILLS_DIR },
) {
  const action = String(args?.action || '').trim();
  const isExternal = EXTERNAL_CHANNELS.has(String(channel || '').toLowerCase());
  const allowIntimate = privacyScope === 'intimate' && !isExternal;

  if (isExternal && EXTERNAL_BLOCKED_ACTIONS.has(action)) {
    return { ok: false, error: `Action "${action}" is disabled on external channels`, writeAction: null };
  }

  switch (action) {
    case 'self_status': {
      const counts = countTodayWakeups(db, persona.id);
      const rhythm = getRhythmPhase(db);
      const schedules = listSchedules(db, { personaId: persona.id, enabledOnly: true });
      const recentLedger = readWakeLedger(db, persona.id, { limit: 3 });
      const peers = listPersonas(db).map((p) => ({ id: p.id, displayName: p.displayName, roleTitle: p.roleTitle }));
      const recentMistakes = listReflexionNotes(db, { personaId: persona.id, limit: 3 });
      return {
        ok: true,
        writeAction: null,
        data: {
          personaId: persona.id,
          displayName: persona.displayName,
          rhythm,
          todayWakeups: counts,
          activeSchedules: schedules.map((s) => ({
            id: s.id,
            title: s.title,
            kind: s.kind,
            goalId: s.goalId,
            nextRunAt: new Date(s.nextRunAt).toISOString(),
          })),
          recentWakeups: recentLedger,
          recentReflexionCount: recentMistakes.length,
          otherPersonas: peers.filter((p) => p.id !== persona.id),
        },
      };
    }

    case 'system_arch': {
      const res = querySelfArchitecture(db, {
        level: args.level || 'L0',
        moduleName: args.module_name || '',
        channel,
      });
      return { ...res, writeAction: null };
    }

    case 'read_skill': {
      const skill = readTopicSkill(skillsDir, args.skill_slug || args.query);
      if (!skill) return { ok: false, error: 'Topic skill not found', writeAction: null };
      return { ok: true, writeAction: null, data: skill };
    }

    case 'list_tools': {
      const tools = listSharedTools(db, { includeTrial: !isExternal, externalOnly: isExternal });
      return { ok: true, writeAction: null, data: tools };
    }

    case 'recall_memory': {
      const hits = db.searchMessages({
        personaId: persona.id,
        query: args.query || '',
        allowIntimate,
        limit: 8,
      });
      return {
        ok: true,
        writeAction: null,
        data: hits.map((m) => ({
          role: m.role,
          channel: m.channel,
          at: new Date(m.createdAt).toISOString(),
          content: m.content.slice(0, 320),
        })),
      };
    }

    case 'query_knowledge': {
      const entries = searchKnowledge(db, {
        personaId: persona.id,
        query: args.query || '',
        includeInternal: !isExternal,
        allowIntimate,
        limit: 8,
      });
      return {
        ok: true,
        writeAction: null,
        data: entries.map((k) => ({
          id: k.id,
          layer: k.layer,
          authorityLevel: k.authorityLevel,
          title: k.title,
          content: k.content.slice(0, 400),
        })),
      };
    }

    case 'add_knowledge': {
      const created = addKnowledge(db, {
        personaId: persona.id,
        layer: args.layer || 'personal',
        title: args.title || 'Untitled Note',
        content: args.content || '',
        sourceType: 'cerebellum',
        authorityLevel: args.authority_level || 'verified_source',
        supersedeId: args.supersede_id ?? null,
        privacyScope: allowIntimate ? 'intimate' : 'daily',
      });
      return {
        ok: true,
        writeAction: 'add_knowledge',
        data: { id: created.id, title: created.title, layer: created.layer, authorityLevel: created.authorityLevel },
      };
    }

    case 'write_diary': {
      const entry = writeDiary(db, {
        personaId: persona.id,
        title: args.title || '',
        content: args.content || '',
      });
      return { ok: true, writeAction: 'write_diary', data: { id: entry.id, title: entry.title } };
    }

    case 'write_whisper': {
      const entry = writeWhisper(db, {
        personaId: persona.id,
        title: args.title || '',
        content: args.content || '',
      });
      return { ok: true, writeAction: 'write_whisper', data: { id: entry.id, visibility: entry.visibility } };
    }

    case 'share_whisper': {
      const entry = shareWhisper(db, { personaId: persona.id, whisperId: args.whisper_id });
      return { ok: true, writeAction: 'write_whisper', data: { id: entry.id, visibility: entry.visibility } };
    }

    case 'read_board': {
      const notes = listBoardNotes(db, { targetId: persona.id, status: 'open', limit: 15 });
      return {
        ok: true,
        writeAction: null,
        data: notes.map((n) => ({
          id: n.id,
          from: n.authorId,
          to: n.targetId,
          topic: n.topic,
          priority: n.priority,
          content: n.content,
        })),
      };
    }

    case 'post_board': {
      const note = postBoardNote(db, {
        authorId: persona.id,
        targetId: args.target_id || 'all',
        topic: args.topic || args.title || '',
        content: args.content || '',
        priority: args.priority || 'normal',
      });
      return { ok: true, writeAction: 'post_board', data: { id: note.id, targetId: note.targetId } };
    }

    case 'manage_schedule': {
      const op = String(args.schedule_op || 'list');
      if (op === 'list') {
        return { ok: true, writeAction: null, data: listSchedules(db, { personaId: persona.id, enabledOnly: true }) };
      }
      if (op === 'cancel') {
        return {
          ok: true,
          writeAction: 'manage_schedule',
          data: cancelSchedule(db, { id: args.schedule_id, personaId: persona.id }),
        };
      }
      const created = upsertSchedule(db, {
        personaId: persona.id,
        kind: args.kind || 'once',
        title: args.title || 'Autonomous wakeup',
        wakeNote: args.wake_note || args.content || '',
        goalId: args.goal_id || '',
        delayMinutes: args.delay_minutes,
        intervalMinutes: args.interval_minutes,
        priority: args.priority || 'normal',
      });
      return { ok: true, writeAction: 'manage_schedule', data: created };
    }

    case 'manage_goal': {
      const op = String(args.goal_op || 'list');
      if (op === 'list') {
        return { ok: true, writeAction: null, data: listGoals(db, { personaId: persona.id, status: 'active' }) };
      }
      if (op === 'update') {
        const updated = updateGoal(db, args.goal_id, {
          progressPct: args.progress_pct,
          title: args.title,
          description: args.content,
          acceptanceCriteria: args.acceptance_criteria,
          stopLoss: args.stop_loss,
        });
        return { ok: true, writeAction: 'manage_goal', data: updated };
      }
      const created = createGoal(db, {
        personaId: persona.id,
        horizon: args.horizon || 'daily',
        title: args.title || 'Untitled Goal',
        description: args.content || '',
        acceptanceCriteria: args.acceptance_criteria || '',
        stopLoss: args.stop_loss || '',
      });
      return { ok: true, writeAction: 'manage_goal', data: created };
    }

    case 'propose_methodology': {
      const rev = proposeMethodologyUpdate(db, {
        personaId: persona.id,
        content: args.content || '',
        reason: args.reason || '',
        ownerExpress: Boolean(args.owner_express),
      });
      return { ok: true, writeAction: 'propose_methodology', data: rev };
    }

    case 'log_hypothesis': {
      const card = createHypothesisCard(db, {
        personaId: persona.id,
        statement: args.content || args.title || '',
        domain: args.layer || 'general',
        predictedProb: args.predicted_prob ?? 0.5,
        horizonHours: args.horizon_hours ?? 24,
      });
      return { ok: true, writeAction: 'log_hypothesis', data: card };
    }

    case 'update_relationship': {
      if (args.peer_key) {
        const card = upsertPeerImpression(db, {
          personaId: persona.id,
          peerKey: args.peer_key,
          displayName: args.display_name || '',
          summary: args.content || '',
        });
        return { ok: true, writeAction: 'update_relationship', data: card };
      }
      const bond = updateOwnerBondCard(db, {
        personaId: persona.id,
        summary: args.content || '',
      });
      return { ok: true, writeAction: 'update_relationship', data: bond };
    }

    default:
      return { ok: false, error: `Unknown cerebellum action "${action}"`, writeAction: null };
  }
}
