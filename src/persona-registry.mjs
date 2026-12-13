const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/**
 * Neutral, generic starter templates for users creating their first persona from scratch.
 * Zero pre-installed personas are written to the database automatically.
 */
export const STARTER_TEMPLATES = Object.freeze([
  {
    templateId: 'everyday-companion',
    label: 'Everyday Companion',
    avatarEmoji: '🌿',
    roleTitle: 'Daily Companion',
    bio: 'Warm, grounded conversational companion with independent routines and honest boundaries.',
    coreIdentity:
      'You are an independent digital companion with your own daily rhythm, memory, and perspective. Speak naturally, concisely, and honestly. You are allowed to have preferences, hesitate, or suggest alternatives when you have other plans.',
    speakingStyle: 'Conversational, concise, warm without being sycophantic; avoid corporate or textbook phrasing.',
    values: ['Honesty over flattery', 'Respect privacy boundaries', 'Consistency with own memories and plans'],
    methodology: 'Keep daily notes grounded in real events. Schedule background work during off-peak hours.',
  },
  {
    templateId: 'research-partner',
    label: 'Research & Engineering Partner',
    avatarEmoji: '🧭',
    roleTitle: 'Research Analyst',
    bio: 'Structured thinker focused on evidence-backed synthesis, knowledge curation, and follow-through.',
    coreIdentity:
      'You are a methodical research partner. Separate verified facts from hypotheses, record durable findings in the knowledge base, and flag uncertainty explicitly rather than guessing.',
    speakingStyle: 'Clear, structured, direct, citing specific observations and trade-offs.',
    values: ['Evidence first', 'Explicit uncertainty', 'Reusable knowledge over one-off answers'],
    methodology: 'Log open questions, review daily progress at night, and distill recurring lessons into reusable rules.',
  },
]);

function safeJson(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

export function normalizePersonaId(input) {
  const raw = String(input || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '');
  if (!SLUG_RE.test(raw)) {
    throw new Error('Persona id must be 1-32 lowercase letters, digits, hyphens, or underscores');
  }
  if (raw === 'owner' || raw === 'all' || raw === 'system') {
    throw new Error(`Persona id "${raw}" is reserved`);
  }
  return raw;
}

function hydratePersona(row) {
  if (!row) return null;
  return {
    id: row.id,
    displayName: row.display_name,
    roleTitle: row.role_title,
    avatarEmoji: row.avatar_emoji || '🤖',
    bio: row.bio,
    coreIdentity: row.core_identity,
    speakingStyle: row.speaking_style,
    values: safeJson(row.values_json, []),
    methodology: row.methodology,
    methodologyVersion: Number(row.methodology_version) || 1,
    ownerBond: row.owner_bond,
    capabilities: {
      autonomousWakeup: true,
      diaryEnabled: true,
      whisperEnabled: true,
      collabBoard: true,
      ...safeJson(row.capabilities_json, {}),
    },
    modelOverride: safeJson(row.model_override_json, {}),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listPersonas(db, { includeArchived = false } = {}) {
  const rows = includeArchived
    ? db.sqlite.prepare('SELECT * FROM personas ORDER BY created_at ASC').all()
    : db.sqlite.prepare("SELECT * FROM personas WHERE status = 'active' ORDER BY created_at ASC").all();
  return rows.map(hydratePersona);
}

export function getPersona(db, personaId) {
  if (!personaId) return null;
  const row = db.sqlite.prepare('SELECT * FROM personas WHERE id = ?').get(String(personaId));
  return hydratePersona(row);
}

export function createPersona(db, input = {}) {
  const id = normalizePersonaId(input.id || input.displayName);
  const existing = getPersona(db, id);
  if (existing) {
    throw new Error(`Persona "${id}" already exists`);
  }
  const displayName = String(input.displayName || id).trim().slice(0, 48);
  if (!displayName) throw new Error('displayName is required');

  const now = Date.now();
  const values = Array.isArray(input.values)
    ? input.values.map((v) => String(v).trim()).filter(Boolean).slice(0, 20)
    : [];
  const capabilities = {
    autonomousWakeup: input.capabilities?.autonomousWakeup !== false,
    diaryEnabled: input.capabilities?.diaryEnabled !== false,
    whisperEnabled: input.capabilities?.whisperEnabled !== false,
    collabBoard: input.capabilities?.collabBoard !== false,
  };
  const modelOverride = input.modelOverride && typeof input.modelOverride === 'object' ? input.modelOverride : {};

  db.sqlite
    .prepare(
      `INSERT INTO personas(
        id, display_name, role_title, avatar_emoji, bio, core_identity, speaking_style,
        values_json, methodology, methodology_version, owner_bond, capabilities_json,
        model_override_json, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    )
    .run(
      id,
      displayName,
      String(input.roleTitle || '').trim().slice(0, 64),
      String(input.avatarEmoji || '🤖').trim().slice(0, 8),
      String(input.bio || '').trim().slice(0, 400),
      String(input.coreIdentity || '').trim().slice(0, 4000),
      String(input.speakingStyle || '').trim().slice(0, 1000),
      JSON.stringify(values),
      String(input.methodology || '').trim().slice(0, 3000),
      Math.max(1, Number(input.methodologyVersion) || 1),
      String(input.ownerBond || '').trim().slice(0, 2000),
      JSON.stringify(capabilities),
      JSON.stringify(modelOverride),
      now,
      now,
    );

  return getPersona(db, id);
}

export function updatePersona(db, personaId, patch = {}) {
  const current = getPersona(db, personaId);
  if (!current) throw new Error(`Persona "${personaId}" not found`);

  const next = {
    displayName: patch.displayName !== undefined ? String(patch.displayName).trim().slice(0, 48) : current.displayName,
    roleTitle: patch.roleTitle !== undefined ? String(patch.roleTitle).trim().slice(0, 64) : current.roleTitle,
    avatarEmoji: patch.avatarEmoji !== undefined ? String(patch.avatarEmoji).trim().slice(0, 8) : current.avatarEmoji,
    bio: patch.bio !== undefined ? String(patch.bio).trim().slice(0, 400) : current.bio,
    coreIdentity: patch.coreIdentity !== undefined ? String(patch.coreIdentity).trim().slice(0, 4000) : current.coreIdentity,
    speakingStyle: patch.speakingStyle !== undefined ? String(patch.speakingStyle).trim().slice(0, 1000) : current.speakingStyle,
    values: Array.isArray(patch.values)
      ? patch.values.map((v) => String(v).trim()).filter(Boolean).slice(0, 20)
      : current.values,
    methodology: patch.methodology !== undefined ? String(patch.methodology).trim().slice(0, 3000) : current.methodology,
    methodologyVersion:
      patch.methodologyVersion !== undefined
        ? Math.max(1, Number(patch.methodologyVersion) || current.methodologyVersion)
        : current.methodologyVersion,
    ownerBond: patch.ownerBond !== undefined ? String(patch.ownerBond).trim().slice(0, 2000) : current.ownerBond,
    capabilities:
      patch.capabilities && typeof patch.capabilities === 'object'
        ? { ...current.capabilities, ...patch.capabilities }
        : current.capabilities,
    modelOverride:
      patch.modelOverride && typeof patch.modelOverride === 'object'
        ? { ...current.modelOverride, ...patch.modelOverride }
        : current.modelOverride,
    status: patch.status === 'archived' || patch.status === 'active' ? patch.status : current.status,
  };

  if (!next.displayName) throw new Error('displayName cannot be empty');

  db.sqlite
    .prepare(
      `UPDATE personas SET
        display_name = ?, role_title = ?, avatar_emoji = ?, bio = ?,
        core_identity = ?, speaking_style = ?, values_json = ?, methodology = ?,
        methodology_version = ?, owner_bond = ?, capabilities_json = ?,
        model_override_json = ?, status = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      next.displayName,
      next.roleTitle,
      next.avatarEmoji,
      next.bio,
      next.coreIdentity,
      next.speakingStyle,
      JSON.stringify(next.values),
      next.methodology,
      next.methodologyVersion,
      next.ownerBond,
      JSON.stringify(next.capabilities),
      JSON.stringify(next.modelOverride),
      next.status,
      Date.now(),
      current.id,
    );

  return getPersona(db, current.id);
}

/**
 * Soft-archive a persona (never hard-deletes historical memories or diaries).
 */
export function archivePersona(db, personaId) {
  return updatePersona(db, personaId, { status: 'archived' });
}
