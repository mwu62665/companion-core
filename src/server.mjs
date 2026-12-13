import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuthManager } from './auth.mjs';
import {
  STARTER_TEMPLATES,
  archivePersona,
  createPersona,
  getPersona,
  listPersonas,
  updatePersona,
} from './persona-registry.mjs';
import { addKnowledge, archiveKnowledge, listKnowledge, searchKnowledge } from './knowledge-engine.mjs';
import { listOwnerVisibleDiaryAndWhispers, writeDiary } from './diary-engine.mjs';
import { listBoardNotes, postBoardNote, resolveBoardNote } from './collab-board.mjs';
import {
  addReflection,
  cancelSchedule,
  countTodayWakeups,
  dispatchDueSchedules,
  getRhythmPhase,
  getWakeupConfig,
  listReflections,
  listSchedules,
  readWakeLedger,
  saveWakeupConfig,
  upsertSchedule,
} from './wakeup-rhythm.mjs';
import { loadOwnerPrivacyTerms, saveOwnerPrivacyTerms } from './outbound-gate.mjs';
import { runChatTurn } from './chat-engine.mjs';
import { createLlmClient } from './llm-client.mjs';
import {
  createGoal,
  listGoals,
  listMethodologyRevisions,
  proposeMethodologyUpdate,
  reviewMethodologyProposal,
  rollbackMethodology,
  updateGoal,
} from './goal-methodology-engine.mjs';
import {
  enqueueForemanTask,
  listForemanTasks,
  resumeTaskWithOwnerInput,
} from './dispatcher.mjs';
import {
  createHypothesisCard,
  evaluateSleepConsolidation,
  listHypothesisCards,
  listReflexionNotes,
  recordReflexion,
  settleHypothesisCard,
  summarizeCalibration,
} from './learning-feedback.mjs';
import { listSharedTools, listTopicSkills, readTopicSkill, recordToolSuccess, registerSharedTool } from './skills-tools.mjs';
import { DEFAULT_SKILLS_DIR } from './cerebellum.mjs';
import { getOwnerBondCard, listPeerImpressions, updateOwnerBondCard, upsertPeerImpression } from './relationship-cards.mjs';
import { evaluateQuotaThrottle, getQuotaState } from './model-router.mjs';
import { querySelfArchitecture } from './self-arch-gateway.mjs';
import { classifyChangeRisk } from './autonomy-gates.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '../web');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-frame-options': 'DENY',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 512 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, relPath) {
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const full = path.join(WEB_DIR, safePath);
  if (!full.startsWith(WEB_DIR) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
    return false;
  }
  const ext = path.extname(full);
  const content = fs.readFileSync(full);
  res.writeHead(200, {
    'content-type': MIME_TYPES[ext] || 'application/octet-stream',
    'cache-control': 'no-store',
    'x-frame-options': 'DENY',
    'content-length': content.length,
  });
  res.end(content);
  return true;
}

export function createCompanionServer({ db, config, llmClient = null }) {
  const llm = llmClient || createLlmClient(config);
  const auth = createAuthManager({ apiToken: config.apiToken });
  let wakeupTimer = null;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const p = url.pathname;
      const m = req.method || 'GET';

      // Public health endpoint
      if (p === '/health' && m === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          service: 'companion-core',
          version: '1.0.0',
          pid: process.pid,
          rhythm: getRhythmPhase(db),
          stats: db.getStats(),
        });
      }

      // Localhost browser auth handshake
      if (p === '/v1/local-auth' && m === 'GET') {
        const issued = auth.issueNonce(req);
        if (!issued.ok) return sendJson(res, issued.status, { ok: false, error: issued.error });
        return sendJson(res, 200, { ok: true, nonce: issued.nonce });
      }
      if (p === '/v1/local-auth/exchange' && m === 'POST') {
        const body = await readJsonBody(req);
        const ex = auth.exchangeNonce(req, body.nonce);
        if (!ex.ok) return sendJson(res, ex.status, { ok: false, error: ex.error });
        return sendJson(res, 200, { ok: true }, { 'set-cookie': ex.cookie });
      }

      // Static Web UI
      if (m === 'GET' && !p.startsWith('/v1/')) {
        const target = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
        if (serveStatic(res, target)) return;
        return sendJson(res, 404, { ok: false, error: 'Not found' });
      }

      // All /v1/* API routes require unified authorizeRequest
      const gate = auth.authorizeRequest(req);
      if (!gate.ok) {
        return sendJson(res, gate.status, { ok: false, error: gate.error });
      }

      // ---- Overview ----
      if (p === '/v1/overview' && m === 'GET') {
        const personas = listPersonas(db).map((persona) => ({
          ...persona,
          todayWakeups: countTodayWakeups(db, persona.id),
          activeSchedules: listSchedules(db, { personaId: persona.id, enabledOnly: true }).length,
        }));
        return sendJson(res, 200, {
          ok: true,
          rhythm: getRhythmPhase(db),
          wakeupConfig: getWakeupConfig(db),
          stats: db.getStats(),
          personas,
          templates: STARTER_TEMPLATES,
          llmConfigured: Boolean(config.n1.apiKey),
          models: { n1: config.n1.model, n2: config.n2.model },
        });
      }

      // ---- Personas CRUD (zero-start) ----
      if (p === '/v1/personas' && m === 'GET') {
        const includeArchived = url.searchParams.get('includeArchived') === '1';
        return sendJson(res, 200, {
          ok: true,
          personas: listPersonas(db, { includeArchived }),
          templates: STARTER_TEMPLATES,
        });
      }
      if (p === '/v1/personas' && m === 'POST') {
        const body = await readJsonBody(req);
        const created = createPersona(db, body);
        return sendJson(res, 201, { ok: true, persona: created });
      }
      const personaMatch = /^\/v1\/personas\/([^/]+)$/.exec(p);
      if (personaMatch) {
        const pid = decodeURIComponent(personaMatch[1]);
        if (m === 'GET') {
          const persona = getPersona(db, pid);
          if (!persona) return sendJson(res, 404, { ok: false, error: 'Persona not found' });
          return sendJson(res, 200, {
            ok: true,
            persona,
            todayWakeups: countTodayWakeups(db, pid),
            recentWakeups: readWakeLedger(db, pid, { limit: 10 }),
          });
        }
        if (m === 'PATCH' || m === 'PUT') {
          const body = await readJsonBody(req);
          const updated = updatePersona(db, pid, body);
          return sendJson(res, 200, { ok: true, persona: updated });
        }
        if (m === 'DELETE') {
          const archived = archivePersona(db, pid);
          return sendJson(res, 200, { ok: true, persona: archived });
        }
      }

      // ---- Chat & Messages ----
      if (p === '/v1/chat' && m === 'POST') {
        const body = await readJsonBody(req);
        if (!body.personaId || !body.message) {
          return sendJson(res, 400, { ok: false, error: 'personaId and message are required' });
        }
        const result = await runChatTurn(db, llm, {
          personaId: body.personaId,
          userMessage: body.message,
          channel: body.channel || 'companion',
          privacyScope: body.privacyScope || 'daily',
          peerId: body.peerId || 'owner',
        });
        return sendJson(res, 200, result);
      }
      if (p === '/v1/messages' && m === 'GET') {
        const personaId = url.searchParams.get('personaId');
        if (!personaId) return sendJson(res, 400, { ok: false, error: 'personaId is required' });
        const messages = db.getRecentMessages({
          personaId,
          channel: url.searchParams.get('channel') || 'companion',
          privacyScope: url.searchParams.get('privacyScope') || 'daily',
          limit: Number(url.searchParams.get('limit') || 40),
        });
        return sendJson(res, 200, { ok: true, messages });
      }

      // ---- Knowledge Base ----
      if (p === '/v1/knowledge' && m === 'GET') {
        const query = url.searchParams.get('q') || '';
        const personaId = url.searchParams.get('personaId') || null;
        const layer = url.searchParams.get('layer') || null;
        const entries = query
          ? searchKnowledge(db, { personaId, query, includeInternal: true, allowIntimate: false, limit: 30 })
          : listKnowledge(db, { personaId, layer, includeInternal: true, allowIntimate: false, limit: 60 });
        return sendJson(res, 200, { ok: true, entries });
      }
      if (p === '/v1/knowledge' && m === 'POST') {
        const body = await readJsonBody(req);
        const entry = addKnowledge(db, body);
        return sendJson(res, 201, { ok: true, entry });
      }
      const kbMatch = /^\/v1\/knowledge\/(\d+)$/.exec(p);
      if (kbMatch && m === 'DELETE') {
        return sendJson(res, 200, archiveKnowledge(db, Number(kbMatch[1])));
      }

      // ---- Diary & Shared Whispers (kept whispers strictly hidden from owner UI) ----
      if (p === '/v1/diary' && m === 'GET') {
        const personaId = url.searchParams.get('personaId') || null;
        const entries = listOwnerVisibleDiaryAndWhispers(db, { personaId, limit: 50 });
        return sendJson(res, 200, { ok: true, entries });
      }
      if (p === '/v1/diary' && m === 'POST') {
        const body = await readJsonBody(req);
        const entry = writeDiary(db, body);
        return sendJson(res, 201, { ok: true, entry });
      }

      // ---- Collaboration Board ----
      if (p === '/v1/board' && m === 'GET') {
        const targetId = url.searchParams.get('targetId') || null;
        const status = url.searchParams.get('status') || 'open';
        return sendJson(res, 200, { ok: true, notes: listBoardNotes(db, { targetId, status, limit: 60 }) });
      }
      if (p === '/v1/board' && m === 'POST') {
        const body = await readJsonBody(req);
        const note = postBoardNote(db, body);
        return sendJson(res, 201, { ok: true, note });
      }
      const boardResolveMatch = /^\/v1\/board\/(\d+)\/resolve$/.exec(p);
      if (boardResolveMatch && m === 'POST') {
        const body = await readJsonBody(req);
        const note = resolveBoardNote(db, {
          id: Number(boardResolveMatch[1]),
          resolution: body.resolution || '',
          status: body.status || 'resolved',
        });
        return sendJson(res, 200, { ok: true, note });
      }

      // ---- Autonomous Schedules & Rhythm ----
      if (p === '/v1/schedules' && m === 'GET') {
        const personaId = url.searchParams.get('personaId') || null;
        return sendJson(res, 200, {
          ok: true,
          rhythm: getRhythmPhase(db),
          config: getWakeupConfig(db),
          schedules: listSchedules(db, { personaId, enabledOnly: false }),
        });
      }
      if (p === '/v1/schedules' && m === 'POST') {
        const body = await readJsonBody(req);
        const schedule = upsertSchedule(db, body);
        return sendJson(res, 201, { ok: true, schedule });
      }
      const schedMatch = /^\/v1\/schedules\/([^/]+)$/.exec(p);
      if (schedMatch && m === 'DELETE') {
        return sendJson(res, 200, cancelSchedule(db, { id: decodeURIComponent(schedMatch[1]) }));
      }
      if (p === '/v1/wakeup/config' && (m === 'PATCH' || m === 'POST')) {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, config: saveWakeupConfig(db, body) });
      }

      // ---- Goals (Living Plan) & Versioned Methodology ----
      if (p === '/v1/goals' && m === 'GET') {
        const personaId = url.searchParams.get('personaId') || null;
        const status = url.searchParams.get('status') || 'active';
        return sendJson(res, 200, { ok: true, goals: listGoals(db, { personaId, status }) });
      }
      if (p === '/v1/goals' && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { ok: true, goal: createGoal(db, body) });
      }
      const goalMatch = /^\/v1\/goals\/([^/]+)$/.exec(p);
      if (goalMatch && (m === 'PATCH' || m === 'PUT')) {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, goal: updateGoal(db, decodeURIComponent(goalMatch[1]), body) });
      }

      if (p === '/v1/methodology' && m === 'GET') {
        const personaId = url.searchParams.get('personaId');
        if (!personaId) return sendJson(res, 400, { ok: false, error: 'personaId is required' });
        const persona = getPersona(db, personaId);
        if (!persona) return sendJson(res, 404, { ok: false, error: 'Persona not found' });
        return sendJson(res, 200, {
          ok: true,
          currentVersion: persona.methodologyVersion,
          currentContent: persona.methodology,
          revisions: listMethodologyRevisions(db, { personaId }),
        });
      }
      if (p === '/v1/methodology/propose' && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { ok: true, revision: proposeMethodologyUpdate(db, body) });
      }
      const methReviewMatch = /^\/v1\/methodology\/(\d+)\/review$/.exec(p);
      if (methReviewMatch && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, {
          ok: true,
          revision: reviewMethodologyProposal(db, {
            revisionId: Number(methReviewMatch[1]),
            verdict: body.verdict || 'approve',
            reviewNote: body.reviewNote || '',
            mergedContent: body.mergedContent ?? null,
          }),
        });
      }
      if (p === '/v1/methodology/rollback' && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, revision: rollbackMethodology(db, body) });
      }

      // ---- Foreman Async Tasks & Human-in-the-Loop Checkpoints ----
      if (p === '/v1/tasks' && m === 'GET') {
        const personaId = url.searchParams.get('personaId') || null;
        const status = url.searchParams.get('status') || null;
        return sendJson(res, 200, { ok: true, tasks: listForemanTasks(db, { personaId, status }) });
      }
      if (p === '/v1/tasks' && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { ok: true, task: enqueueForemanTask(db, body) });
      }
      const resumeMatch = /^\/v1\/tasks\/([^/]+)\/resume$/.exec(p);
      if (resumeMatch && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, {
          ok: true,
          task: resumeTaskWithOwnerInput(db, {
            taskId: decodeURIComponent(resumeMatch[1]),
            ownerInput: body.ownerInput || '',
          }),
        });
      }

      // ---- Four-in-One Learning, Reflexion, Hypotheses & Brier Calibration ----
      if (p === '/v1/learning/reflexion' && m === 'GET') {
        const personaId = url.searchParams.get('personaId') || null;
        return sendJson(res, 200, { ok: true, notes: listReflexionNotes(db, { personaId }) });
      }
      if (p === '/v1/learning/reflexion' && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { ok: true, note: recordReflexion(db, body) });
      }
      if (p === '/v1/learning/hypotheses' && m === 'GET') {
        const personaId = url.searchParams.get('personaId') || null;
        const status = url.searchParams.get('status') || null;
        return sendJson(res, 200, {
          ok: true,
          hypotheses: listHypothesisCards(db, { personaId, status }),
          calibration: summarizeCalibration(db, { personaId }),
        });
      }
      if (p === '/v1/learning/hypotheses' && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { ok: true, hypothesis: createHypothesisCard(db, body) });
      }
      const settleMatch = /^\/v1\/learning\/hypotheses\/([^/]+)\/settle$/.exec(p);
      if (settleMatch && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, {
          ok: true,
          hypothesis: settleHypothesisCard(db, {
            id: decodeURIComponent(settleMatch[1]),
            actualOutcome: Boolean(body.actualOutcome),
            resolutionNote: body.resolutionNote || '',
          }),
        });
      }
      if (p === '/v1/learning/sleep-consolidate' && m === 'POST') {
        const body = await readJsonBody(req);
        if (!body.personaId) return sendJson(res, 400, { ok: false, error: 'personaId is required' });
        return sendJson(res, 200, { ok: true, result: evaluateSleepConsolidation(db, { personaId: body.personaId }) });
      }

      // ---- Progressive Topic Skills & Shared Tool Registry ----
      if (p === '/v1/skills' && m === 'GET') {
        const slug = url.searchParams.get('slug');
        if (slug) {
          const skill = readTopicSkill(DEFAULT_SKILLS_DIR, slug);
          if (!skill) return sendJson(res, 404, { ok: false, error: 'Skill not found' });
          return sendJson(res, 200, { ok: true, skill });
        }
        return sendJson(res, 200, { ok: true, skills: listTopicSkills(DEFAULT_SKILLS_DIR) });
      }
      if (p === '/v1/tools' && m === 'GET') {
        return sendJson(res, 200, { ok: true, tools: listSharedTools(db) });
      }
      if (p === '/v1/tools' && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { ok: true, tool: registerSharedTool(db, body) });
      }
      const toolSuccMatch = /^\/v1\/tools\/([^/]+)\/success$/.exec(p);
      if (toolSuccMatch && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, {
          ok: true,
          ...recordToolSuccess(db, { name: decodeURIComponent(toolSuccMatch[1]), dayKey: body.dayKey }),
        });
      }

      // ---- Persistent Relationship Cards ----
      if (p === '/v1/relationships' && m === 'GET') {
        const personaId = url.searchParams.get('personaId');
        if (!personaId) return sendJson(res, 400, { ok: false, error: 'personaId is required' });
        return sendJson(res, 200, {
          ok: true,
          ownerBond: getOwnerBondCard(db, personaId),
          peerImpressions: listPeerImpressions(db, { personaId }),
        });
      }
      if (p === '/v1/relationships' && m === 'POST') {
        const body = await readJsonBody(req);
        if (!body.personaId) return sendJson(res, 400, { ok: false, error: 'personaId is required' });
        if (body.peerKey) {
          return sendJson(res, 200, { ok: true, peerImpression: upsertPeerImpression(db, body) });
        }
        return sendJson(res, 200, { ok: true, ownerBond: updateOwnerBondCard(db, body) });
      }

      // ---- Quota, Self-Arch Vision & Deterministic Risk Classification ----
      if (p === '/v1/quota' && m === 'GET') {
        const { phase } = getRhythmPhase(db);
        return sendJson(res, 200, {
          ok: true,
          state: getQuotaState(db),
          throttle: evaluateQuotaThrottle(db, { lane: 'autonomous', phase }),
        });
      }
      if (p === '/v1/self-arch' && m === 'GET') {
        const level = url.searchParams.get('level') || 'L0';
        const moduleName = url.searchParams.get('module') || '';
        return sendJson(res, 200, querySelfArchitecture(db, { level, moduleName, channel: 'companion' }));
      }
      if (p === '/v1/autonomy/classify' && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, classification: classifyChangeRisk(body) });
      }

      // ---- Reflections ----
      if (p === '/v1/reflections' && m === 'GET') {
        const personaId = url.searchParams.get('personaId') || null;
        return sendJson(res, 200, { ok: true, reflections: listReflections(db, { personaId, limit: 30 }) });
      }
      if (p === '/v1/reflections' && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { ok: true, reflection: addReflection(db, body) });
      }

      // ---- Owner Privacy Terms ----
      if (p === '/v1/privacy/terms' && m === 'GET') {
        return sendJson(res, 200, { ok: true, terms: loadOwnerPrivacyTerms(db) });
      }
      if (p === '/v1/privacy/terms' && (m === 'POST' || m === 'PUT')) {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, terms: saveOwnerPrivacyTerms(db, body.terms || []) });
      }

      return sendJson(res, 404, { ok: false, error: 'Route not found' });
    } catch (err) {
      const msg = err?.message || 'Internal server error';
      const status = /not found/i.test(msg) ? 404 : /required|invalid|reserved|already exists|too large/i.test(msg) ? 400 : 500;
      return sendJson(res, status, { ok: false, error: msg });
    }
  });

  function startWakeupLoop() {
    if (!config.wakeupEnabled || wakeupTimer) return;
    wakeupTimer = setInterval(() => {
      dispatchDueSchedules(db, {
        onWake: async (sched) => {
          if (!config.n1.apiKey) {
            return { writeActions: [], summary: 'Wake skipped: LLM API key not configured', aborted: true };
          }
          const turn = await runChatTurn(db, llm, {
            personaId: sched.personaId,
            userMessage: `[Scheduled Wakeup: ${sched.title}] ${sched.wakeNote || 'Review your status and take any needed action.'}`,
            channel: 'wakeup',
            privacyScope: 'daily',
            wakeNote: sched.wakeNote || sched.title,
            persistUserMessage: false,
          });
          return {
            writeActions: turn.writeActions,
            summary: (turn.reply || '').slice(0, 200),
            aborted: turn.blocked,
          };
        },
      }).catch(() => {});
    }, 60_000);
    wakeupTimer.unref();
  }

  function stopWakeupLoop() {
    if (wakeupTimer) {
      clearInterval(wakeupTimer);
      wakeupTimer = null;
    }
  }

  return { server, startWakeupLoop, stopWakeupLoop };
}
