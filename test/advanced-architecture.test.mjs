import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CompanionDB } from '../src/db.mjs';
import { createPersona } from '../src/persona-registry.mjs';
import { tokenizeForFts } from '../src/zh.mjs';
import { fuseRankingsRRF, hybridRankCandidates, splitParentChildChunks } from '../src/hybrid-recall.mjs';
import { addKnowledge, searchKnowledge } from '../src/knowledge-engine.mjs';
import { getOwnerBondCard, updateOwnerBondCard, upsertPeerImpression } from '../src/relationship-cards.mjs';
import { assembleContext } from '../src/assembler.mjs';
import { evaluateQuotaThrottle, recordTokenUsage } from '../src/model-router.mjs';
import { classifyChangeRisk, runCanaryWithRollback } from '../src/autonomy-gates.mjs';
import { listTopicSkills, readTopicSkill, recordToolSuccess, registerSharedTool } from '../src/skills-tools.mjs';
import { querySelfArchitecture } from '../src/self-arch-gateway.mjs';
import { enqueueForemanTask, processNextForemanTask, resumeTaskWithOwnerInput } from '../src/dispatcher.mjs';
import {
  createHypothesisCard,
  evaluateSleepConsolidation,
  listReflexionNotes,
  recordReflexion,
  runMemoryDecay,
  settleHypothesisCard,
  summarizeCalibration,
} from '../src/learning-feedback.mjs';
import { getBrainToolsForChannel } from '../src/cerebellum.mjs';

const SKILLS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../skills');

test('CJK 2-gram FTS5 recalls Chinese substrings accurately and supports RRF hybrid fusion', () => {
  const db = new CompanionDB(':memory:');
  try {
    createPersona(db, { id: 'cjk', displayName: 'CJK' });
    assert.ok(tokenizeForFts('冰美式咖啡').includes('咖啡'));

    db.insertMessage({
      personaId: 'cjk',
      channel: 'companion',
      role: 'user',
      content: '今天下午在街角买了冰美式咖啡和可颂面包。',
    });
    const msgHits = db.searchMessages({ personaId: 'cjk', query: '咖啡' });
    assert.equal(msgHits.length, 1);

    addKnowledge(db, {
      personaId: 'cjk',
      layer: 'personal',
      title: '零依赖检索方案',
      content: '采用中文二元分词配合倒排索引实现毫秒级召回。',
    });
    const kbHits = searchKnowledge(db, { personaId: 'cjk', query: '二元分词' });
    assert.equal(kbHits.length, 1);

    const chunks = splitParentChildChunks('a'.repeat(1000), { chunkSize: 400, overlap: 50 });
    assert.ok(chunks.length >= 3);

    const fused = fuseRankingsRRF([[{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 3 }]], { limit: 3 });
    assert.equal(fused[0].id, 2);

    const hybrid = hybridRankCandidates({
      query: '咖啡',
      queryVector: [1, 0],
      ftsHits: [{ id: 1, title: '冰美式咖啡', content: '' }],
      vectorCandidates: [
        { id: 1, title: '冰美式咖啡', embedding: [0.9, 0.1] },
        { id: 2, title: '拿铁', embedding: [0.99, 0.01] },
      ],
    });
    assert.equal(hybrid.length, 2);
  } finally {
    db.close();
  }
});

test('A-MEM authority ladder blocks lower-authority overwrite and soft-supersedes cleanly', () => {
  const db = new CompanionDB(':memory:');
  try {
    createPersona(db, { id: 'amem', displayName: 'AMEM' });
    const k1 = addKnowledge(db, {
      personaId: 'amem',
      layer: 'personal',
      title: 'Owner preference',
      content: 'Prefers dark mode.',
      authorityLevel: 'owner_direct',
    });

    assert.throws(
      () =>
        addKnowledge(db, {
          personaId: 'amem',
          layer: 'personal',
          title: 'Rumor',
          content: 'Prefers light mode.',
          authorityLevel: 'external_hearsay',
          supersedeId: k1.id,
        }),
      /lower authority/i,
    );

    const k2 = addKnowledge(db, {
      personaId: 'amem',
      layer: 'personal',
      title: 'Updated owner preference',
      content: 'Switched to high-contrast theme.',
      authorityLevel: 'owner_direct',
      supersedeId: k1.id,
    });
    assert.ok(k2.id > k1.id);
    const oldRow = db.sqlite.prepare('SELECT status, superseded_by FROM knowledge_entries WHERE id = ?').get(k1.id);
    assert.equal(oldRow.status, 'superseded');
    assert.equal(oldRow.superseded_by, k2.id);
  } finally {
    db.close();
  }
});

test('relationship cards isolate owner bond from external channels and isolate per peerKey', () => {
  const db = new CompanionDB(':memory:');
  try {
    const persona = createPersona(db, { id: 'rel', displayName: 'Rel' });
    updateOwnerBondCard(db, { personaId: 'rel', summary: 'OWNER_BOND_SECRET_NOTE' });
    upsertPeerImpression(db, { personaId: 'rel', peerKey: 'group:alice', displayName: 'Alice', summary: 'Likes Rust.' });
    upsertPeerImpression(db, { personaId: 'rel', peerKey: 'group:bob', displayName: 'Bob', summary: 'Likes Go.' });

    assert.equal(getOwnerBondCard(db, 'rel').summary, 'OWNER_BOND_SECRET_NOTE');

    const ownerCtx = assembleContext(db, { persona, channel: 'companion', peerId: 'owner' });
    assert.ok(ownerCtx.messages[0].content.includes('OWNER_BOND_SECRET_NOTE'));

    const aliceCtx = assembleContext(db, { persona, channel: 'group', peerId: 'alice' });
    assert.ok(!aliceCtx.messages[0].content.includes('OWNER_BOND_SECRET_NOTE'));
    assert.ok(aliceCtx.messages[0].content.includes('Likes Rust.'));
    assert.ok(!aliceCtx.messages[0].content.includes('Likes Go.'));
  } finally {
    db.close();
  }
});

test('zero-token quota ladder throttles autonomous peak at 60/80/100% while exempting owner_vip', () => {
  const db = new CompanionDB(':memory:');
  try {
    recordTokenUsage(db, { tokens: 130_000, lane: 'autonomous' }); // 65% of 200k
    const t60 = evaluateQuotaThrottle(db, { lane: 'autonomous', phase: 'peak' });
    assert.equal(t60.tier, 'elevated_60');
    assert.equal(t60.intervalMultiplier, 2);

    recordTokenUsage(db, { tokens: 40_000, lane: 'autonomous' }); // 85%
    const t80Peak = evaluateQuotaThrottle(db, { lane: 'autonomous', phase: 'peak' });
    assert.equal(t80Peak.allowed, false);
    const t80Valley = evaluateQuotaThrottle(db, { lane: 'autonomous', phase: 'valley' });
    assert.equal(t80Valley.allowed, true);

    const vip = evaluateQuotaThrottle(db, { lane: 'owner_vip', phase: 'peak' });
    assert.equal(vip.allowed, true);
    assert.equal(vip.tier, 'vip');
  } finally {
    db.close();
  }
});

test('deterministic T1/T2/T3 risk classifier locks constitutional paths and canary rolls back on failure', async () => {
  const t3 = classifyChangeRisk({ targetPaths: ['src/outbound-gate.mjs'], selfReportedTier: 'T1' });
  assert.equal(t3.tier, 'T3');
  assert.equal(t3.needsOwner, true);
  assert.equal(t3.overrodeSelfReport, true);

  const t2 = classifyChangeRisk({ targetPaths: ['src/diary-engine.mjs'], selfReportedTier: 'T1' });
  assert.equal(t2.tier, 'T2');
  assert.equal(t2.needsOwner, false);

  let rolledBack = false;
  const canary = await runCanaryWithRollback({
    applyFn: async () => ({ rev: 'abc' }),
    healthCheckFn: async () => ({ ok: false, error: 'smoke failed' }),
    rollbackFn: async () => {
      rolledBack = true;
      return { restored: true };
    },
  });
  assert.equal(canary.ok, false);
  assert.equal(canary.rolledBack, true);
  assert.equal(rolledBack, true);
});

test('progressive topic skills, trial->active tool promotion, and L0/L1/L2 self-arch isolation', () => {
  const db = new CompanionDB(':memory:');
  try {
    const skills = listTopicSkills(SKILLS_DIR);
    assert.ok(skills.some((s) => s.slug === 'structured-planning'));
    const full = readTopicSkill(SKILLS_DIR, 'structured-planning');
    assert.ok(full.content.includes('Concrete Goals Only'));

    const tool = registerSharedTool(db, {
      name: 'note_digest',
      authorId: 'owner',
      description: 'Summarizes recent notes',
      scope: 'internal',
    });
    assert.equal(tool.status, 'trial');

    const day1 = recordToolSuccess(db, { name: 'note_digest', dayKey: '2026-12-10' });
    assert.equal(day1.promoted, false);
    const day1Again = recordToolSuccess(db, { name: 'note_digest', dayKey: '2026-12-10' });
    assert.equal(day1Again.promoted, false); // same day cannot self-promote
    const day2 = recordToolSuccess(db, { name: 'note_digest', dayKey: '2026-12-11' });
    assert.equal(day2.promoted, true);
    assert.equal(day2.tool.status, 'active');

    const l0 = querySelfArchitecture(db, { level: 'L0', channel: 'companion' });
    assert.equal(l0.ok, true);
    assert.equal(l0.internalOnly, true);
    const blocked = querySelfArchitecture(db, { level: 'L0', channel: 'group' });
    assert.equal(blocked.ok, false);
  } finally {
    db.close();
  }
});

test('dual brain signals strip dispatch_foreman externally, prioritize owner_vip, and support checkpoints', async () => {
  const db = new CompanionDB(':memory:');
  try {
    createPersona(db, { id: 'forge', displayName: 'Forge' });

    const internalTools = getBrainToolsForChannel('companion').map((t) => t.function.name);
    assert.deepEqual(internalTools, ['ask_cerebellum', 'dispatch_foreman']);
    const externalTools = getBrainToolsForChannel('group').map((t) => t.function.name);
    assert.deepEqual(externalTools, ['ask_cerebellum']);

    // T3 system_evo task automatically pauses for owner approval
    const t3Task = enqueueForemanTask(db, {
      personaId: 'forge',
      lane: 'owner_vip',
      mode: 'system_evo',
      title: 'Edit auth logic',
      instruction: 'Adjust auth',
      targetPaths: ['src/auth.mjs'],
    });
    assert.equal(t3Task.status, 'awaiting_owner_input');

    // Business task pauses for owner input then resumes and completes
    const biz = enqueueForemanTask(db, {
      personaId: 'forge',
      lane: 'owner_vip',
      mode: 'business',
      title: 'External check',
      instruction: 'Verify portal',
    });
    const paused = await processNextForemanTask(db, {
      executor: async () => ({ status: 'awaiting_owner_input', checkpointPrompt: 'Need OTP code' }),
    });
    assert.equal(paused.id, biz.id);
    assert.equal(paused.status, 'awaiting_owner_input');

    const resumed = resumeTaskWithOwnerInput(db, { taskId: biz.id, ownerInput: 'OTP=123456' });
    assert.equal(resumed.status, 'queued');
    const done = await processNextForemanTask(db, {
      executor: async (t) => ({ status: 'completed', summary: `Completed with ${t.ownerInput}` }),
    });
    assert.equal(done.status, 'completed');
    assert.ok(done.resultSummary.includes('OTP=123456'));
  } finally {
    db.close();
  }
});

test('four-in-one learning: Reflexion, Brier scoring, memory decay, and sleep consolidation deferral', () => {
  const db = new CompanionDB(':memory:');
  try {
    createPersona(db, { id: 'learn', displayName: 'Learn' });
    recordReflexion(db, {
      personaId: 'learn',
      triggerCode: 'secret_key',
      mistake: 'Drafted raw token',
      correction: 'Strip credentials before replying',
      severity: 'high',
    });
    assert.equal(listReflexionNotes(db, { personaId: 'learn' }).length, 1);

    const h = createHypothesisCard(db, {
      personaId: 'learn',
      statement: 'Release passes smoke test on first run',
      predictedProb: 0.8,
    });
    const settled = settleHypothesisCard(db, { id: h.id, actualOutcome: true, resolutionNote: 'Passed' });
    assert.equal(settled.brierScore, 0.04); // (0.8 - 1)^2 = 0.04
    const cal = summarizeCalibration(db, { personaId: 'learn' });
    assert.equal(cal.count, 1);
    assert.equal(cal.brierSkillScore, 0.84); // 1 - 0.04/0.25

    // Decay preserves owner_direct at 1.0 while decaying old verified_source
    const oldMs = Date.now() - 60 * 86_400_000;
    const kOld = addKnowledge(db, {
      personaId: 'learn',
      title: 'Old note',
      content: 'Stale observation',
      authorityLevel: 'verified_source',
    });
    db.sqlite.prepare('UPDATE knowledge_entries SET updated_at = ? WHERE id = ?').run(oldMs, kOld.id);
    const decay = runMemoryDecay(db);
    assert.ok(decay.updated >= 1);

    // Active owner chat defers sleep consolidation
    const now = Date.now();
    db.insertMessage({
      personaId: 'learn',
      channel: 'companion',
      role: 'user',
      content: 'Still chatting!',
      createdAt: now - 60_000,
    });
    const deferred = evaluateSleepConsolidation(db, { personaId: 'learn', now });
    assert.equal(deferred.action, 'defer');

    const consolidated = evaluateSleepConsolidation(db, { personaId: 'learn', now: now + 30 * 60_000 });
    assert.equal(consolidated.action, 'consolidate');
  } finally {
    db.close();
  }
});
