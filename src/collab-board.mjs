/**
 * Multi-Persona Collaboration Board
 * Supports posting notes targeting a specific persona (`targetId`), all personas (`all`),
 * or the owner (`owner`), plus resolution & soft-archiving.
 */

const VALID_STATUSES = new Set(['open', 'resolved', 'archived']);

function hydratePost(row) {
  if (!row) return null;
  return {
    id: row.id,
    authorId: row.author_id,
    targetId: row.target_id,
    topic: row.topic,
    content: row.content,
    priority: row.priority,
    status: row.status,
    resolution: row.resolution,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function postBoardNote(
  db,
  { authorId, targetId = 'all', topic = '', content, priority = 'normal' },
) {
  const safeContent = String(content || '').trim().slice(0, 2000);
  if (!safeContent) throw new Error('Board note content is required');
  const now = Date.now();
  const safePriority = ['urgent', 'high', 'normal', 'low'].includes(priority) ? priority : 'normal';
  const res = db.sqlite
    .prepare(
      `INSERT INTO board_posts(author_id, target_id, topic, content, priority, status, resolution, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'open', '', ?, ?)`,
    )
    .run(
      String(authorId || 'owner'),
      String(targetId || 'all'),
      String(topic || '').trim().slice(0, 120),
      safeContent,
      safePriority,
      now,
      now,
    );
  return hydratePost(db.sqlite.prepare('SELECT * FROM board_posts WHERE id = ?').get(Number(res.lastInsertRowid)));
}

export function listBoardNotes(db, { targetId = null, status = 'open', limit = 50 } = {}) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const clauses = [];
  const params = [];
  if (targetId) {
    clauses.push("(target_id = ? OR target_id = 'all')");
    params.push(String(targetId));
  }
  if (status && VALID_STATUSES.has(status)) {
    clauses.push('status = ?');
    params.push(status);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  params.push(safeLimit);
  return db.sqlite
    .prepare(`SELECT * FROM board_posts ${where} ORDER BY created_at DESC LIMIT ?`)
    .all(...params)
    .map(hydratePost);
}

export function resolveBoardNote(db, { id, resolution = '', status = 'resolved' }) {
  const nextStatus = status === 'archived' ? 'archived' : 'resolved';
  db.sqlite
    .prepare('UPDATE board_posts SET status = ?, resolution = ?, updated_at = ? WHERE id = ?')
    .run(nextStatus, String(resolution || '').trim().slice(0, 1000), Date.now(), Number(id));
  return hydratePost(db.sqlite.prepare('SELECT * FROM board_posts WHERE id = ?').get(Number(id)));
}
