/**
 * Diary & Whisper Engine
 *   - diary:   visible to owner & persona (recent actions, feelings, observations)
 *   - whisper: starts as `kept` (strictly private to the persona itself; NEVER exposed
 *              to owner UI or other personas until explicitly promoted to `shared`).
 */

function safeJson(raw, fallback) {
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

function hydrateEntry(row) {
  if (!row) return null;
  return {
    id: row.id,
    personaId: row.persona_id,
    kind: row.kind,
    visibility: row.visibility,
    title: row.title,
    content: row.content,
    tags: safeJson(row.tags_json, []),
    createdAt: row.created_at,
    sharedAt: row.shared_at || null,
  };
}

export function writeDiary(db, { personaId, title = '', content, tags = [] }) {
  const safeContent = String(content || '').trim().slice(0, 4000);
  if (!safeContent) throw new Error('Diary content is required');
  const now = Date.now();
  const res = db.sqlite
    .prepare(
      `INSERT INTO diary_entries(persona_id, kind, visibility, title, content, tags_json, created_at)
       VALUES (?, 'diary', 'owner', ?, ?, ?, ?)`,
    )
    .run(
      String(personaId),
      String(title || '').trim().slice(0, 120),
      safeContent,
      JSON.stringify(Array.isArray(tags) ? tags.slice(0, 12) : []),
      now,
    );
  return hydrateEntry(db.sqlite.prepare('SELECT * FROM diary_entries WHERE id = ?').get(Number(res.lastInsertRowid)));
}

export function writeWhisper(db, { personaId, title = '', content, tags = [] }) {
  const safeContent = String(content || '').trim().slice(0, 4000);
  if (!safeContent) throw new Error('Whisper content is required');
  const now = Date.now();
  const res = db.sqlite
    .prepare(
      `INSERT INTO diary_entries(persona_id, kind, visibility, title, content, tags_json, created_at)
       VALUES (?, 'whisper', 'kept', ?, ?, ?, ?)`,
    )
    .run(
      String(personaId),
      String(title || '').trim().slice(0, 120),
      safeContent,
      JSON.stringify(Array.isArray(tags) ? tags.slice(0, 12) : []),
      now,
    );
  return hydrateEntry(db.sqlite.prepare('SELECT * FROM diary_entries WHERE id = ?').get(Number(res.lastInsertRowid)));
}

export function shareWhisper(db, { personaId, whisperId }) {
  const row = db.sqlite
    .prepare("SELECT * FROM diary_entries WHERE id = ? AND persona_id = ? AND kind = 'whisper'")
    .get(Number(whisperId), String(personaId));
  if (!row) throw new Error('Whisper not found');
  const now = Date.now();
  db.sqlite
    .prepare("UPDATE diary_entries SET visibility = 'shared', shared_at = ? WHERE id = ?")
    .run(now, row.id);
  return hydrateEntry(db.sqlite.prepare('SELECT * FROM diary_entries WHERE id = ?').get(row.id));
}

/**
 * List entries visible to the owner UI:
 *   - includes all `diary` entries
 *   - includes ONLY `shared` whispers (`kept` whispers are NEVER returned to owner)
 */
export function listOwnerVisibleDiaryAndWhispers(db, { personaId = null, limit = 30 } = {}) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 30));
  const rows = personaId
    ? db.sqlite
        .prepare(
          `SELECT * FROM diary_entries
           WHERE persona_id = ? AND (kind = 'diary' OR (kind = 'whisper' AND visibility = 'shared'))
           ORDER BY created_at DESC LIMIT ?`,
        )
        .all(String(personaId), safeLimit)
    : db.sqlite
        .prepare(
          `SELECT * FROM diary_entries
           WHERE (kind = 'diary' OR (kind = 'whisper' AND visibility = 'shared'))
           ORDER BY created_at DESC LIMIT ?`,
        )
        .all(safeLimit);
  return rows.map(hydrateEntry);
}

/**
 * List private entries for a persona's own internal context (includes its own `kept` whispers).
 */
export function listPersonaSelfDiary(db, { personaId, limit = 6 } = {}) {
  const safeLimit = Math.max(1, Math.min(30, Number(limit) || 6));
  const diaries = db.sqlite
    .prepare("SELECT * FROM diary_entries WHERE persona_id = ? AND kind = 'diary' ORDER BY created_at DESC LIMIT ?")
    .all(String(personaId), safeLimit)
    .map(hydrateEntry);
  const keptWhispers = db.sqlite
    .prepare(
      "SELECT * FROM diary_entries WHERE persona_id = ? AND kind = 'whisper' AND visibility = 'kept' ORDER BY created_at DESC LIMIT ?",
    )
    .all(String(personaId), Math.min(4, safeLimit))
    .map(hydrateEntry);
  return { diaries, keptWhispers };
}
