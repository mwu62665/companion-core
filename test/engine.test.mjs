import test from 'node:test';
import assert from 'node:assert/strict';
import { CompanionDB } from '../src/db.mjs';
import { createPersona, getPersona } from '../src/persona-registry.mjs';
import {
  createGoal,
  listGoals,
  listMethodologyRevisions,
  proposeMethodologyUpdate,
  reviewMethodologyProposal,
  rollbackMethodology,
  updateGoal,
} from '../src/goal-methodology-engine.mjs';
import { checkOutboundGate, saveOwnerPrivacyTerms } from '../src/outbound-gate.mjs';
import { runChatTurn } from '../src/chat-engine.mjs';
import {
  canWakeUnderBudget,
  dispatchDueSchedules,
  pushWakeLedger,
  readWakeLedger,
  saveWakeupConfig,
  upsertSchedule,
} from '../src/wakeup-rhythm.mjs';

test('0ms outbound safety gate blocks secrets, internal names, PII, and custom owner terms', () => {
  const db = new CompanionDB(':memory:');
  try {
    saveOwnerPrivacyTerms(db, ['TopSecretProjectX']);

    const fakeKey = 'sk-' + '1234567890abcdef1234';
    const secretHit = checkOutboundGate(`Here is my key ${fakeKey}`, { channel: 'companion', db });
    assert.equal(secretHit.allowed, false);
    assert.equal(secretHit.action, 'rewrite');

    const toolHit = checkOutboundGate('I will call ask_cerebellum now.', { channel: 'companion', db });
    assert.equal(toolHit.allowed, false);

    const extPii = checkOutboundGate('Reach me at test@example.com or 192.168.1.5', { channel: 'group', db });
    assert.equal(extPii.allowed, false);

    const customTerm = checkOutboundGate('Working on TopSecretProjectX today', { channel: 'group', db });
    assert.equal(customTerm.allowed, false);

    const dropOnRetry = checkOutboundGate(fakeKey, { channel: 'companion', retryCount: 1, db });
    assert.equal(dropOnRetry.action, 'drop');

    const clean = checkOutboundGate('Sounds good, let us do it tonight!', { channel: 'group', db });
    assert.equal(clean.allowed, true);
  } finally {
    db.close();
  }
});

test('N1/N2 multi-hop chat turn executes ask_cerebellum, deduplicates repeat calls, and rewrites unsafe drafts', async () => {
  const db = new CompanionDB(':memory:');
  try {
    createPersona(db, { id: 'sol', displayName: 'Sol' });

    let step = 0;
    const mockLlm = {
      async chat() {
        step++;
        if (step === 1) {
          return {
            content: '',
            toolCalls: [
              {
                id: 'tc1',
                name: 'ask_cerebellum',
                arguments: { action: 'write_diary', title: 'Test', content: 'Checked status.' },
              },
              {
                id: 'tc2',
                name: 'ask_cerebellum',
                arguments: { action: 'write_diary', title: 'Test', content: 'Checked status.' },
              },
            ],
          };
        }
        if (step === 2) {
          // Intentionally leak internal function name to trigger safety rewrite
          return { content: 'Done via ask_cerebellum!', toolCalls: [] };
        }
        return { content: 'All set, I noted that down in my diary.', toolCalls: [] };
      },
    };

    const res = await runChatTurn(db, mockLlm, {
      personaId: 'sol',
      userMessage: 'Please note this down.',
      channel: 'companion',
    });

    assert.equal(res.ok, true);
    assert.equal(res.blocked, false);
    assert.equal(res.reply, 'All set, I noted that down in my diary.');
    assert.equal(res.toolTrace.length, 2);
    assert.equal(res.toolTrace[0].ok, true);
    assert.equal(res.toolTrace[1].ok, false); // duplicate blocked
    assert.deepEqual(res.writeActions, ['write_diary']);
  } finally {
    db.close();
  }
});

test('autonomous wakeup enforces daily peak budget, urgent bypass, and records H3a wake ledger', async () => {
  const db = new CompanionDB(':memory:');
  try {
    createPersona(db, { id: 'lyra', displayName: 'Lyra' });
    saveWakeupConfig(db, {
      maxWakeupsPerDay: { peak: 1, valley: 2 },
      enforceDailyWakeBudget: true,
      urgentBypassesBudget: true,
    });

    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    const noonMs = noon.getTime();

    upsertSchedule(db, {
      id: 's1',
      personaId: 'lyra',
      title: 'First wakeup',
      nextRunAt: noonMs - 1000,
      priority: 'normal',
    });
    upsertSchedule(db, {
      id: 's2',
      personaId: 'lyra',
      title: 'Second normal wakeup (should hit budget)',
      nextRunAt: noonMs - 500,
      priority: 'normal',
    });
    upsertSchedule(db, {
      id: 's3',
      personaId: 'lyra',
      title: 'Urgent wakeup (bypasses budget)',
      nextRunAt: noonMs - 100,
      priority: 'urgent',
    });

    const ran = [];
    const results = await dispatchDueSchedules(db, {
      now: noonMs,
      onWake: async (sched) => {
        ran.push(sched.id);
        return { writeActions: ['add_knowledge'], summary: `Ran ${sched.id}` };
      },
    });

    assert.deepEqual(ran, ['s1', 's3']);
    assert.equal(results[1].skipped, true);

    const ledger = readWakeLedger(db, 'lyra');
    assert.equal(ledger.length, 3);
    assert.equal(ledger[0].verdict, 'productive');
    assert.equal(ledger[1].verdict, 'skipped_budget');
    assert.equal(ledger[2].verdict, 'productive');

    const check = canWakeUnderBudget(db, 'lyra', { priority: 'normal', now: noon });
    assert.equal(check.allowed, false);
    const urgentCheck = canWakeUnderBudget(db, 'lyra', { priority: 'urgent', now: noon });
    assert.equal(urgentCheck.allowed, true);
  } finally {
    db.close();
  }
});

test('goal-driven living plan and versioned methodology support propose, cooldown, approve, and rollback', () => {
  const db = new CompanionDB(':memory:');
  try {
    createPersona(db, {
      id: 'vega',
      displayName: 'Vega',
      methodology: 'v1: baseline routine.',
    });

    const g = createGoal(db, {
      personaId: 'vega',
      horizon: 'daily',
      title: 'Finish architecture review',
      acceptanceCriteria: 'All tests green',
      stopLoss: 'Stop if blocked > 30m',
    });
    assert.equal(g.status, 'active');
    const done = updateGoal(db, g.id, { progressPct: 100 });
    assert.equal(done.status, 'completed');
    assert.equal(listGoals(db, { personaId: 'vega', status: 'active' }).length, 0);

    // Propose v2
    const t0 = Date.now();
    const rev2 = proposeMethodologyUpdate(db, {
      personaId: 'vega',
      content: 'v2: run heavy tasks during valley hours.',
      reason: 'Better quota efficiency',
      now: t0,
    });
    assert.equal(rev2.version, 2);
    assert.equal(rev2.status, 'proposed');

    // Cooldown blocks immediate second proposal unless ownerExpress=true
    assert.throws(
      () =>
        proposeMethodologyUpdate(db, {
          personaId: 'vega',
          content: 'v2b: rush change',
          now: t0 + 5 * 60_000,
        }),
      /cooldown/i,
    );

    // Approve v2 -> snapshots v1 as archived and activates v2
    const approved = reviewMethodologyProposal(db, {
      revisionId: rev2.id,
      verdict: 'approve',
      reviewNote: 'Looks solid',
    });
    assert.equal(approved.status, 'active');
    assert.equal(getPersona(db, 'vega').methodologyVersion, 2);
    assert.equal(getPersona(db, 'vega').methodology, 'v2: run heavy tasks during valley hours.');

    // One-click rollback to v1
    const rolled = rollbackMethodology(db, { personaId: 'vega', targetVersion: 1 });
    assert.equal(rolled.version, 1);
    assert.equal(getPersona(db, 'vega').methodologyVersion, 1);
    assert.equal(getPersona(db, 'vega').methodology, 'v1: baseline routine.');
    assert.ok(listMethodologyRevisions(db, { personaId: 'vega' }).length >= 2);
  } finally {
    db.close();
  }
});
