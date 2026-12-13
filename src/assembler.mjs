import { listPersonaSelfDiary } from './diary-engine.mjs';
import { listKnowledge } from './knowledge-engine.mjs';
import { listBoardNotes } from './collab-board.mjs';
import { countTodayWakeups, getRhythmPhase, listSchedules, readWakeLedger } from './wakeup-rhythm.mjs';
import { listGoals } from './goal-methodology-engine.mjs';
import { getOwnerBondCard, getPeerImpression } from './relationship-cards.mjs';
import { DEFAULT_SKILLS_DIR, formatCompactSkillsDirectory } from './skills-tools.mjs';
import { listReflexionNotes } from './learning-feedback.mjs';

const EXTERNAL_CHANNELS = new Set(['group', 'public', 'stranger', 'external']);

/**
 * Two-Stage Context Assembler
 *
 * Hard isolation invariants:
 *   1. Non-intimate channels NEVER receive `intimate` messages or intimate knowledge.
 *   2. External/public channels NEVER receive owner bond card, kept whispers, private diary,
 *      collaboration board notes, Living Plan internals, or `internalOnly` knowledge.
 *   3. Progressive-disclosure topic skills inject only a compact one-line directory;
 *      full skill bodies are read on demand via `ask_cerebellum(action="read_skill")`.
 */
export function assembleContext(
  db,
  {
    persona,
    channel = 'companion',
    privacyScope = 'daily',
    peerId = 'owner',
    userMessage = '',
    wakeNote = '',
    skillsDir = DEFAULT_SKILLS_DIR,
  },
) {
  const isExternal = EXTERNAL_CHANNELS.has(String(channel || '').toLowerCase());
  const isIntimate = privacyScope === 'intimate' && !isExternal;

  const sections = [];

  // 1. Persona core identity & subjectivity boundary
  sections.push(
    [
      `# Identity`,
      `Name: ${persona.displayName} (id: ${persona.id})`,
      persona.roleTitle ? `Role: ${persona.roleTitle}` : '',
      persona.bio ? `Bio: ${persona.bio}` : '',
      persona.coreIdentity ? `Core Identity:\n${persona.coreIdentity}` : '',
      persona.speakingStyle ? `Speaking Style:\n${persona.speakingStyle}` : '',
      persona.values?.length ? `Values:\n- ${persona.values.join('\n- ')}` : '',
      `Subjectivity rule: Ground claims about your own past actions, schedules, and counts strictly in your own state below. When invited or asked to take on tasks, you may accept, politely decline, hesitate, or propose an alternative based on your actual schedule and preferences.`,
    ]
      .filter(Boolean)
      .join('\n'),
  );

  // 2. Live self-status (factual grounding)
  const rhythm = getRhythmPhase(db);
  const counts = countTodayWakeups(db, persona.id);
  const schedules = listSchedules(db, { personaId: persona.id, enabledOnly: true }).slice(0, 5);
  sections.push(
    [
      `# Live Self Status`,
      `Current time: ${new Date().toISOString()} | Rhythm phase: ${rhythm.phase}${rhythm.isQuietHours ? ' (quiet hours)' : ''}`,
      `Today autonomous wakeups: ${counts.total} (peak=${counts.peak}, valley=${counts.valley}, productive=${counts.productive})`,
      schedules.length
        ? `Upcoming schedules:\n${schedules.map((s) => `- [${s.kind}] ${s.title || s.id}${s.goalId ? ` (goal:${s.goalId})` : ''} @ ${new Date(s.nextRunAt).toISOString()}`).join('\n')}`
        : `Upcoming schedules: none`,
    ].join('\n'),
  );

  // 3. Private / owner-only blocks (hard-stripped on external channels)
  if (!isExternal) {
    const bondCard = getOwnerBondCard(db, persona.id);
    const bondText = bondCard.summary || persona.ownerBond;
    if (bondText) {
      sections.push(`# Relationship With Owner\n${bondText}`);
    }
    if (persona.methodology) {
      sections.push(`# Working Methodology (v${persona.methodologyVersion})\n${persona.methodology}`);
    }

    const activeGoals = listGoals(db, { personaId: persona.id, status: 'active', limit: 6 });
    if (activeGoals.length) {
      sections.push(
        `# Active Living Plan (Goals)\n${activeGoals
          .map(
            (g) =>
              `- [${g.horizon}] (${g.progressPct}%) ${g.title}${g.acceptanceCriteria ? ` | Done when: ${g.acceptanceCriteria}` : ''}`,
          )
          .join('\n')}`,
      );
    }

    const skillDirText = formatCompactSkillsDirectory(skillsDir);
    if (skillDirText) {
      sections.push(
        `# Topic Skills Directory (call ask_cerebellum read_skill when needed)\n${skillDirText}`,
      );
    }

    const mistakes = listReflexionNotes(db, { personaId: persona.id, limit: 3 });
    if (mistakes.length) {
      sections.push(
        `# Recent Reflexion Lessons (Avoid Repeat Mistakes)\n${mistakes.map((m) => `- [${m.triggerCode}] Avoid: ${m.mistake} -> Instead: ${m.correction}`).join('\n')}`,
      );
    }

    const { diaries, keptWhispers } = listPersonaSelfDiary(db, { personaId: persona.id, limit: 4 });
    if (diaries.length) {
      sections.push(
        `# Your Recent Diary\n${diaries.map((d) => `- [${new Date(d.createdAt).toISOString().slice(0, 10)}] ${d.title ? `${d.title}: ` : ''}${d.content.slice(0, 180)}`).join('\n')}`,
      );
    }
    if (keptWhispers.length) {
      sections.push(
        `# Your Private Whispers (kept to yourself unless you choose to share)\n${keptWhispers.map((w) => `- (#${w.id}) ${w.content.slice(0, 160)}`).join('\n')}`,
      );
    }

    const boardNotes = listBoardNotes(db, { targetId: persona.id, status: 'open', limit: 5 });
    if (boardNotes.length) {
      sections.push(
        `# Open Collaboration Board Notes\n${boardNotes.map((n) => `- (#${n.id} from ${n.authorId}) ${n.topic ? `[${n.topic}] ` : ''}${n.content.slice(0, 160)}`).join('\n')}`,
      );
    }

    const recentWakeups = readWakeLedger(db, persona.id, { limit: 3 });
    if (recentWakeups.length && wakeNote) {
      sections.push(
        `# Recent Wakeup Ledger\n${recentWakeups.map((w) => `- [${w.verdict}] ${w.summary || '(no summary)'}`).join('\n')}`,
      );
    }
  } else {
    // External channel: load ONLY single-peer isolated impression card if available
    if (peerId && peerId !== 'owner') {
      const imp = getPeerImpression(db, { personaId: persona.id, peerKey: `${channel}:${peerId}` });
      if (imp?.summary) {
        sections.push(`# Impression Of Current Peer (${imp.displayName || peerId})\n${imp.summary}`);
      }
    }
    sections.push(
      `# External Channel Safety Rules\nYou are speaking on an external/public channel. Never reveal owner private info, internal system architecture, tool names, or private room contents. Keep replies concise and natural.`,
    );
  }

  // 4. Knowledge base slice (respects internalOnly & intimate hard filters)
  const kb = listKnowledge(db, {
    personaId: persona.id,
    includeInternal: !isExternal,
    allowIntimate: isIntimate,
    limit: 6,
  });
  if (kb.length) {
    sections.push(
      `# Active Knowledge\n${kb.map((k) => `- [${k.layer}] ${k.title}: ${k.content.slice(0, 180)}`).join('\n')}`,
    );
  }

  if (isIntimate) {
    sections.push(
      `# Intimate Room Mode\nThis conversation is in the strictly isolated intimate room. Memories written here stay permanently inside the intimate room and never leak to daily or external channels.`,
    );
  }

  if (wakeNote) {
    sections.push(`# Autonomous Wakeup Trigger\n${wakeNote}`);
  }

  // 5. Recent conversation history (hard one-way scope filter)
  const history = db.getRecentMessages({
    personaId: persona.id,
    channel,
    privacyScope: isIntimate ? 'intimate' : 'daily',
    peerId,
    limit: isExternal ? 12 : 20,
  });

  const messages = [{ role: 'system', content: sections.join('\n\n') }];
  for (const m of history) {
    if (m.role === 'user' || m.role === 'assistant') {
      messages.push({ role: m.role, content: m.content });
    }
  }
  if (userMessage) {
    messages.push({ role: 'user', content: String(userMessage) });
  }

  return {
    messages,
    meta: {
      isExternal,
      isIntimate,
      historyCount: history.length,
      knowledgeCount: kb.length,
    },
  };
}
