/**
 * Persistent Relationship & Impression Card Layer (Strict Channel Isolation)
 *
 * 1. Owner Bond Card (per persona, <= 500 chars):
 *    - Tracks evolving rapport, communication habits, and trust with the owner.
 *    - Hard-stripped from all external/public/group channels.
 * 2. Peer Impression Card (per persona + peerKey, e.g. `group_user:123` or `persona:nova`):
 *    - Isolated per individual peer so impressions never bleed across contacts.
 */

const OWNER_BOND_PREFIX = 'owner_bond_card:';
const MAX_BOND_CHARS = 500;
const MAX_IMPRESSION_CHARS = 400;

export function getOwnerBondCard(db, personaId) {
  const saved = db.getSetting(`${OWNER_BOND_PREFIX}${personaId}`, null);
  if (!saved || typeof saved !== 'object') {
    return { personaId: String(personaId), summary: '', highlights: [], updatedAt: null };
  }
  return {
    personaId: String(personaId),
    summary: String(saved.summary || '').slice(0, MAX_BOND_CHARS),
    highlights: Array.isArray(saved.highlights) ? saved.highlights.slice(0, 8) : [],
    updatedAt: saved.updatedAt || null,
  };
}

export function updateOwnerBondCard(db, { personaId, summary = '', highlights = null }) {
  const cur = getOwnerBondCard(db, personaId);
  const next = {
    personaId: String(personaId),
    summary: String(summary || cur.summary).trim().slice(0, MAX_BOND_CHARS),
    highlights: Array.isArray(highlights)
      ? highlights.map((h) => String(h).trim()).filter(Boolean).slice(0, 8)
      : cur.highlights,
    updatedAt: Date.now(),
  };
  db.setSetting(`${OWNER_BOND_PREFIX}${personaId}`, next);
  return next;
}

export function getPeerImpression(db, { personaId, peerKey }) {
  if (!personaId || !peerKey) return null;
  const row = db.sqlite
    .prepare('SELECT * FROM peer_impressions WHERE persona_id = ? AND peer_key = ?')
    .get(String(personaId), String(peerKey));
  if (!row) return null;
  return {
    personaId: row.persona_id,
    peerKey: row.peer_key,
    displayName: row.display_name,
    summary: row.summary,
    updatedAt: row.updated_at,
  };
}

export function upsertPeerImpression(db, { personaId, peerKey, displayName = '', summary = '' }) {
  const safeKey = String(peerKey || '').trim().slice(0, 80);
  if (!safeKey) throw new Error('peerKey is required');
  const now = Date.now();
  db.sqlite
    .prepare(
      `INSERT INTO peer_impressions(persona_id, peer_key, display_name, summary, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(persona_id, peer_key) DO UPDATE SET
         display_name = excluded.display_name,
         summary = excluded.summary,
         updated_at = excluded.updated_at`,
    )
    .run(
      String(personaId),
      safeKey,
      String(displayName || '').trim().slice(0, 64),
      String(summary || '').trim().slice(0, MAX_IMPRESSION_CHARS),
      now,
    );
  return getPeerImpression(db, { personaId, peerKey: safeKey });
}

export function listPeerImpressions(db, { personaId, limit = 30 } = {}) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 30));
  return db.sqlite
    .prepare('SELECT * FROM peer_impressions WHERE persona_id = ? ORDER BY updated_at DESC LIMIT ?')
    .all(String(personaId), safeLimit)
    .map((row) => ({
      personaId: row.persona_id,
      peerKey: row.peer_key,
      displayName: row.display_name,
      summary: row.summary,
      updatedAt: row.updated_at,
    }));
}
