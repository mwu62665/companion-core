import { buildFtsMatchQuery, tokenizeForFts } from './zh.mjs';

/**
 * Three-Tier Knowledge Base with CJK Bigram FTS5 & Authority-Ranked Soft Superseding (A-MEM)
 *   - shared:   global facts/rules visible to all personas
 *   - domain:   domain methodology / reusable playbooks
 *   - personal: persona-specific learned notes
 *
 * Authority ladder (higher supersedes lower, never hard-deletes):
 *   owner_direct (4) > primary_evidence (3) > verified_source (2) > external_hearsay (1)
 */

const VALID_LAYERS = new Set(['shared', 'domain', 'personal']);

export const AUTHORITY_RANK = Object.freeze({
  owner_direct: 4,
  primary_evidence: 3,
  verified_source: 2,
  external_hearsay: 1,
});

function safeJson(raw, fallback) {
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

function hydrateKnowledge(row) {
  if (!row) return null;
  return {
    id: row.id,
    personaId: row.persona_id,
    layer: row.layer,
    category: row.category,
    title: row.title,
    content: row.content,
    tags: safeJson(row.tags_json, []),
    sourceType: row.source_type,
    authorityLevel: row.authority_level || 'verified_source',
    supersededBy: row.superseded_by || null,
    decayScore: Number(row.decay_score ?? 1.0),
    privacyScope: row.privacy_scope,
    internalOnly: Boolean(row.internal_only),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function addKnowledge(
  db,
  {
    personaId = '*',
    layer = 'personal',
    category = 'general',
    title,
    content,
    tags = [],
    sourceType = 'manual',
    authorityLevel = 'verified_source',
    privacyScope = 'daily',
    internalOnly = false,
    supersedeId = null,
  },
) {
  const safeLayer = VALID_LAYERS.has(layer) ? layer : 'personal';
  const safeTitle = String(title || '').trim().slice(0, 160);
  const safeContent = String(content || '').trim().slice(0, 8000);
  if (!safeTitle || !safeContent) throw new Error('Knowledge title and content are required');

  const safeAuthority = AUTHORITY_RANK[authorityLevel] ? authorityLevel : 'verified_source';
  const now = Date.now();
  const cleanTags = Array.isArray(tags) ? tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 16) : [];
  const searchTokens = tokenizeForFts(`${safeTitle} ${safeContent} ${cleanTags.join(' ')}`);

  // If superseding an existing entry, verify authority is >= old entry's authority
  if (supersedeId != null) {
    const oldRow = db.sqlite.prepare('SELECT * FROM knowledge_entries WHERE id = ?').get(Number(supersedeId));
    if (oldRow) {
      const oldRank = AUTHORITY_RANK[oldRow.authority_level] || 2;
      const newRank = AUTHORITY_RANK[safeAuthority] || 2;
      if (newRank < oldRank) {
        throw new Error(
          `Cannot supersede entry #${supersedeId} (${oldRow.authority_level}) with lower authority (${safeAuthority})`,
        );
      }
    }
  }

  const res = db.sqlite
    .prepare(
      `INSERT INTO knowledge_entries(
        persona_id, layer, category, title, content, search_tokens, tags_json,
        source_type, authority_level, decay_score, privacy_scope, internal_only, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1.0, ?, ?, 'active', ?, ?)`,
    )
    .run(
      safeLayer === 'shared' ? '*' : String(personaId || '*'),
      safeLayer,
      String(category || 'general').trim().slice(0, 48),
      safeTitle,
      safeContent,
      searchTokens,
      JSON.stringify(cleanTags),
      String(sourceType || 'manual').trim().slice(0, 48),
      safeAuthority,
      privacyScope === 'intimate' ? 'intimate' : 'daily',
      internalOnly ? 1 : 0,
      now,
      now,
    );

  const newId = Number(res.lastInsertRowid);
  if (supersedeId != null) {
    db.sqlite
      .prepare("UPDATE knowledge_entries SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?")
      .run(newId, now, Number(supersedeId));
  }

  return hydrateKnowledge(db.sqlite.prepare('SELECT * FROM knowledge_entries WHERE id = ?').get(newId));
}

export function listKnowledge(
  db,
  { personaId = null, layer = null, includeInternal = true, allowIntimate = false, limit = 50 } = {},
) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const clauses = ["status = 'active'"];
  const params = [];

  if (personaId) {
    clauses.push("(persona_id = ? OR persona_id = '*')");
    params.push(String(personaId));
  }
  if (layer && VALID_LAYERS.has(layer)) {
    clauses.push('layer = ?');
    params.push(layer);
  }
  if (!includeInternal) clauses.push('internal_only = 0');
  if (!allowIntimate) clauses.push("privacy_scope != 'intimate'");

  params.push(safeLimit);
  const rows = db.sqlite
    .prepare(
      `SELECT * FROM knowledge_entries WHERE ${clauses.join(' AND ')} ORDER BY decay_score DESC, updated_at DESC LIMIT ?`,
    )
    .all(...params);
  return rows.map(hydrateKnowledge);
}

export function searchKnowledge(
  db,
  { personaId = null, query = '', includeInternal = true, allowIntimate = false, limit = 8 } = {},
) {
  const q = String(query || '').trim();
  if (!q) return listKnowledge(db, { personaId, includeInternal, allowIntimate, limit });

  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 8));
  const fts = buildFtsMatchQuery(q);

  const clauses = ["k.status = 'active'"];
  const params = [];
  if (personaId) {
    clauses.push("(k.persona_id = ? OR k.persona_id = '*')");
    params.push(String(personaId));
  }
  if (!includeInternal) clauses.push('k.internal_only = 0');
  if (!allowIntimate) clauses.push("k.privacy_scope != 'intimate'");

  let rows = [];
  if (fts) {
    try {
      rows = db.sqlite
        .prepare(
          `SELECT k.* FROM knowledge_fts f
           JOIN knowledge_entries k ON k.id = f.rowid
           WHERE knowledge_fts MATCH ? AND ${clauses.join(' AND ')}
           ORDER BY k.decay_score DESC, k.updated_at DESC LIMIT ?`,
        )
        .all(fts, ...params, safeLimit);
    } catch {
      rows = [];
    }
  }

  if (!rows.length) {
    const like = `%${q}%`;
    rows = db.sqlite
      .prepare(
        `SELECT k.* FROM knowledge_entries k
         WHERE (k.title LIKE ? OR k.content LIKE ?) AND ${clauses.join(' AND ')}
         ORDER BY k.decay_score DESC, k.updated_at DESC LIMIT ?`,
      )
      .all(like, like, ...params, safeLimit);
  }
  return rows.map(hydrateKnowledge);
}

export function archiveKnowledge(db, id) {
  db.sqlite
    .prepare("UPDATE knowledge_entries SET status = 'archived', updated_at = ? WHERE id = ?")
    .run(Date.now(), Number(id));
  return { ok: true, id: Number(id), status: 'archived' };
}
