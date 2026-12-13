import test from 'node:test';
import assert from 'node:assert/strict';
import { CompanionDB } from '../src/db.mjs';
import { archivePersona, createPersona, getPersona, listPersonas, updatePersona } from '../src/persona-registry.mjs';
import { addKnowledge, searchKnowledge } from '../src/knowledge-engine.mjs';
import {
  listOwnerVisibleDiaryAndWhispers,
  listPersonaSelfDiary,
  shareWhisper,
  writeDiary,
  writeWhisper,
} from '../src/diary-engine.mjs';
import { assembleContext } from '../src/assembler.mjs';

test('starts with zero hardcoded personas and supports full zero-start CRUD', () => {
  const db = new CompanionDB(':memory:');
  try {
    assert.equal(listPersonas(db).length, 0);

    const p = createPersona(db, {
      id: 'nova',
      displayName: 'Nova',
      roleTitle: 'Research Partner',
      coreIdentity: 'Independent analytical partner.',
      values: ['Honesty', 'Clarity'],
    });
    assert.equal(p.id, 'nova');
    assert.equal(listPersonas(db).length, 1);

    const updated = updatePersona(db, 'nova', { speakingStyle: 'Concise and direct.' });
    assert.equal(updated.speakingStyle, 'Concise and direct.');

    archivePersona(db, 'nova');
    assert.equal(listPersonas(db).length, 0);
    assert.equal(listPersonas(db, { includeArchived: true }).length, 1);
    assert.equal(getPersona(db, 'nova').status, 'archived');
  } finally {
    db.close();
  }
});

test('enforces strict one-way intimate isolation across messages, search, and assembler', () => {
  const db = new CompanionDB(':memory:');
  try {
    const persona = createPersona(db, {
      id: 'echo',
      displayName: 'Echo',
      ownerBond: 'Close personal bond with owner.',
    });

    db.insertMessage({
      personaId: 'echo',
      channel: 'companion',
      privacyScope: 'daily',
      role: 'user',
      content: 'Daily planning note about coffee.',
    });
    db.insertMessage({
      personaId: 'echo',
      channel: 'companion',
      privacyScope: 'intimate',
      role: 'user',
      content: 'INTIMATE_SECRET_TOKEN_999 private conversation.',
    });

    // Daily query cannot see intimate message
    const dailyMsgs = db.getRecentMessages({ personaId: 'echo', channel: 'companion', privacyScope: 'daily' });
    assert.equal(dailyMsgs.length, 1);
    assert.ok(!dailyMsgs.some((m) => m.content.includes('INTIMATE_SECRET_TOKEN_999')));

    // Default FTS search cannot see intimate message
    const dailySearch = db.searchMessages({ personaId: 'echo', query: 'INTIMATE_SECRET_TOKEN_999', allowIntimate: false });
    assert.equal(dailySearch.length, 0);

    // Intimate FTS search can see it when explicitly inside intimate scope
    const intimateSearch = db.searchMessages({ personaId: 'echo', query: 'INTIMATE_SECRET_TOKEN_999', allowIntimate: true });
    assert.equal(intimateSearch.length, 1);

    // External channel strips ownerBond & internal-only knowledge
    addKnowledge(db, {
      personaId: 'echo',
      layer: 'personal',
      title: 'Internal note',
      content: 'INTERNAL_ARCH_DETAIL_ABC',
      internalOnly: true,
    });
    const extCtx = assembleContext(db, { persona, channel: 'group', privacyScope: 'intimate' });
    assert.equal(extCtx.meta.isExternal, true);
    assert.equal(extCtx.meta.isIntimate, false);
    assert.ok(!extCtx.messages[0].content.includes('Close personal bond'));
    assert.ok(!extCtx.messages[0].content.includes('INTERNAL_ARCH_DETAIL_ABC'));
  } finally {
    db.close();
  }
});

test('enforces kept whisper isolation until explicitly shared', () => {
  const db = new CompanionDB(':memory:');
  try {
    createPersona(db, { id: 'iris', displayName: 'Iris' });
    writeDiary(db, { personaId: 'iris', title: 'Morning', content: 'Organized notes.' });
    const w = writeWhisper(db, { personaId: 'iris', title: 'Private thought', content: 'UNSHARED_WHISPER_42' });

    const ownerVisibleBefore = listOwnerVisibleDiaryAndWhispers(db, { personaId: 'iris' });
    assert.equal(ownerVisibleBefore.length, 1);
    assert.ok(!ownerVisibleBefore.some((e) => e.content.includes('UNSHARED_WHISPER_42')));

    const selfView = listPersonaSelfDiary(db, { personaId: 'iris' });
    assert.equal(selfView.keptWhispers.length, 1);

    shareWhisper(db, { personaId: 'iris', whisperId: w.id });
    const ownerVisibleAfter = listOwnerVisibleDiaryAndWhispers(db, { personaId: 'iris' });
    assert.equal(ownerVisibleAfter.length, 2);
  } finally {
    db.close();
  }
});

test('three-tier knowledge search respects internalOnly filter', () => {
  const db = new CompanionDB(':memory:');
  try {
    createPersona(db, { id: 'atlas', displayName: 'Atlas' });
    addKnowledge(db, { personaId: '*', layer: 'shared', title: 'Shared Rule', content: 'Always verify facts.' });
    addKnowledge(db, {
      personaId: 'atlas',
      layer: 'personal',
      title: 'Secret Ops',
      content: 'Verify facts internally.',
      internalOnly: true,
    });

    const internalHits = searchKnowledge(db, { personaId: 'atlas', query: 'facts', includeInternal: true });
    assert.equal(internalHits.length, 2);

    const externalHits = searchKnowledge(db, { personaId: 'atlas', query: 'facts', includeInternal: false });
    assert.equal(externalHits.length, 1);
    assert.equal(externalHits[0].title, 'Shared Rule');
  } finally {
    db.close();
  }
});
