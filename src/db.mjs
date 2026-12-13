import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildFtsMatchQuery, tokenizeForFts } from './zh.mjs';

function ensureParentDir(dbPath) {
  if (!dbPath || dbPath === ':memory:') return;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
}

function safeJsonParse(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

export class CompanionDB {
  constructor(dbPath = ':memory:') {
    ensureParentDir(dbPath);
    this.dbPath = dbPath;
    this.sqlite = new DatabaseSync(dbPath);
    this.sqlite.exec('PRAGMA journal_mode = WAL;');
    this.sqlite.exec('PRAGMA foreign_keys = ON;');
    this.sqlite.exec('PRAGMA busy_timeout = 5000;');
    this._initSchema();
  }

  _initSchema() {
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS personas (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        role_title TEXT NOT NULL DEFAULT '',
        avatar_emoji TEXT NOT NULL DEFAULT '🤖',
        bio TEXT NOT NULL DEFAULT '',
        core_identity TEXT NOT NULL DEFAULT '',
        speaking_style TEXT NOT NULL DEFAULT '',
        values_json TEXT NOT NULL DEFAULT '[]',
        methodology TEXT NOT NULL DEFAULT '',
        methodology_version INTEGER NOT NULL DEFAULT 1,
        owner_bond TEXT NOT NULL DEFAULT '',
        capabilities_json TEXT NOT NULL DEFAULT '{}',
        model_override_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        persona_id TEXT NOT NULL,
        channel TEXT NOT NULL DEFAULT 'companion',
        privacy_scope TEXT NOT NULL DEFAULT 'daily',
        peer_id TEXT NOT NULL DEFAULT 'owner',
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        search_tokens TEXT NOT NULL DEFAULT '',
        meta_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_messages_persona_scope_time
        ON messages(persona_id, privacy_scope, channel, created_at DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        search_tokens,
        content='messages',
        content_rowid='id',
        tokenize='unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS trg_messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, search_tokens) VALUES (new.id, new.search_tokens);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_messages_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, search_tokens) VALUES ('delete', old.id, old.search_tokens);
      END;

      CREATE TABLE IF NOT EXISTS knowledge_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        persona_id TEXT NOT NULL DEFAULT '*',
        layer TEXT NOT NULL DEFAULT 'personal',
        category TEXT NOT NULL DEFAULT 'general',
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        search_tokens TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        source_type TEXT NOT NULL DEFAULT 'manual',
        authority_level TEXT NOT NULL DEFAULT 'verified_source',
        superseded_by INTEGER,
        decay_score REAL NOT NULL DEFAULT 1.0,
        privacy_scope TEXT NOT NULL DEFAULT 'daily',
        internal_only INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_knowledge_persona_layer
        ON knowledge_entries(persona_id, layer, status, updated_at DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
        search_tokens,
        content='knowledge_entries',
        content_rowid='id',
        tokenize='unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS trg_knowledge_ai AFTER INSERT ON knowledge_entries BEGIN
        INSERT INTO knowledge_fts(rowid, search_tokens) VALUES (new.id, new.search_tokens);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_knowledge_ad AFTER DELETE ON knowledge_entries BEGIN
        INSERT INTO knowledge_fts(knowledge_fts, rowid, search_tokens) VALUES ('delete', old.id, old.search_tokens);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_knowledge_au AFTER UPDATE ON knowledge_entries BEGIN
        INSERT INTO knowledge_fts(knowledge_fts, rowid, search_tokens) VALUES ('delete', old.id, old.search_tokens);
        INSERT INTO knowledge_fts(rowid, search_tokens) VALUES (new.id, new.search_tokens);
      END;

      CREATE TABLE IF NOT EXISTS diary_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        persona_id TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'diary',
        visibility TEXT NOT NULL DEFAULT 'owner',
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        shared_at INTEGER,
        FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_diary_persona_kind_time
        ON diary_entries(persona_id, kind, visibility, created_at DESC);

      CREATE TABLE IF NOT EXISTS board_posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        author_id TEXT NOT NULL,
        target_id TEXT NOT NULL DEFAULT 'all',
        topic TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'normal',
        status TEXT NOT NULL DEFAULT 'open',
        resolution TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_board_target_status
        ON board_posts(target_id, status, created_at DESC);

      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        persona_id TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'once',
        title TEXT NOT NULL DEFAULT '',
        wake_note TEXT NOT NULL DEFAULT '',
        intent_id TEXT NOT NULL DEFAULT '',
        goal_id TEXT NOT NULL DEFAULT '',
        next_run_at INTEGER NOT NULL,
        interval_minutes INTEGER NOT NULL DEFAULT 0,
        priority TEXT NOT NULL DEFAULT 'normal',
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_schedules_due
        ON schedules(enabled, next_run_at ASC);

      CREATE TABLE IF NOT EXISTS reflections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        persona_id TEXT NOT NULL,
        period TEXT NOT NULL DEFAULT 'daily',
        summary TEXT NOT NULL,
        lessons_json TEXT NOT NULL DEFAULT '[]',
        next_focus TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_reflections_persona_time
        ON reflections(persona_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS peer_impressions (
        persona_id TEXT NOT NULL,
        peer_key TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (persona_id, peer_key),
        FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS goals (
        id TEXT PRIMARY KEY,
        persona_id TEXT NOT NULL,
        horizon TEXT NOT NULL DEFAULT 'daily',
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        acceptance_criteria TEXT NOT NULL DEFAULT '',
        stop_loss TEXT NOT NULL DEFAULT '',
        progress_pct INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_goals_persona_status
        ON goals(persona_id, status, updated_at DESC);

      CREATE TABLE IF NOT EXISTS methodology_revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        persona_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        content TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'proposed',
        review_note TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        applied_at INTEGER,
        FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_methodology_persona_status
        ON methodology_revisions(persona_id, status, version DESC);

      CREATE TABLE IF NOT EXISTS foreman_tasks (
        id TEXT PRIMARY KEY,
        persona_id TEXT NOT NULL,
        lane TEXT NOT NULL DEFAULT 'autonomous',
        mode TEXT NOT NULL DEFAULT 'business',
        title TEXT NOT NULL,
        instruction TEXT NOT NULL,
        goal_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'queued',
        checkpoint_prompt TEXT NOT NULL DEFAULT '',
        owner_input TEXT NOT NULL DEFAULT '',
        result_summary TEXT NOT NULL DEFAULT '',
        error_text TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_foreman_status
        ON foreman_tasks(status, lane, created_at ASC);

      CREATE TABLE IF NOT EXISTS reflexion_notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        persona_id TEXT NOT NULL,
        channel TEXT NOT NULL DEFAULT 'companion',
        trigger_code TEXT NOT NULL DEFAULT 'general',
        mistake TEXT NOT NULL,
        correction TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'medium',
        created_at INTEGER NOT NULL,
        FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_reflexion_persona_time
        ON reflexion_notes(persona_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS hypothesis_cards (
        id TEXT PRIMARY KEY,
        persona_id TEXT NOT NULL,
        statement TEXT NOT NULL,
        domain TEXT NOT NULL DEFAULT 'general',
        predicted_prob REAL NOT NULL DEFAULT 0.5,
        verify_by INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        actual_outcome INTEGER,
        brier_score REAL,
        resolution_note TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        settled_at INTEGER,
        FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_hypothesis_due
        ON hypothesis_cards(status, verify_by ASC);

      CREATE TABLE IF NOT EXISTS shared_tools (
        name TEXT PRIMARY KEY,
        author_id TEXT NOT NULL,
        description TEXT NOT NULL,
        scope TEXT NOT NULL DEFAULT 'internal',
        input_schema_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'trial',
        success_days_json TEXT NOT NULL DEFAULT '[]',
        usage_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  close() {
    try {
      this.sqlite.close();
    } catch {
      // ignore double close
    }
  }

  // ---- Settings KV ----

  getSetting(key, fallback = null) {
    const row = this.sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(String(key));
    if (!row) return fallback;
    return safeJsonParse(row.value, row.value);
  }

  setSetting(key, value) {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    const now = Date.now();
    this.sqlite
      .prepare(
        `INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(String(key), serialized, now);
    return value;
  }

  // ---- Messages (with strict intimate one-way isolation + CJK bigram FTS5) ----

  insertMessage({
    personaId,
    channel = 'companion',
    privacyScope = 'daily',
    peerId = 'owner',
    role,
    content,
    meta = {},
    createdAt = Date.now(),
  }) {
    const scope = privacyScope === 'intimate' ? 'intimate' : 'daily';
    const text = String(content);
    const tokens = tokenizeForFts(text);
    const res = this.sqlite
      .prepare(
        `INSERT INTO messages(persona_id, channel, privacy_scope, peer_id, role, content, search_tokens, meta_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        String(personaId),
        String(channel),
        scope,
        String(peerId),
        String(role),
        text,
        tokens,
        JSON.stringify(meta || {}),
        Number(createdAt),
      );
    return Number(res.lastInsertRowid);
  }

  getRecentMessages({
    personaId,
    channel = 'companion',
    privacyScope = 'daily',
    peerId = null,
    limit = 20,
  }) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 20));
    const scopeFilter = privacyScope === 'intimate' ? 'intimate' : 'daily';
    let rows;
    if (peerId != null && peerId !== '') {
      rows = this.sqlite
        .prepare(
          `SELECT * FROM messages
           WHERE persona_id = ? AND channel = ? AND privacy_scope = ? AND peer_id = ?
           ORDER BY created_at DESC, id DESC LIMIT ?`,
        )
        .all(String(personaId), String(channel), scopeFilter, String(peerId), safeLimit);
    } else {
      rows = this.sqlite
        .prepare(
          `SELECT * FROM messages
           WHERE persona_id = ? AND channel = ? AND privacy_scope = ?
           ORDER BY created_at DESC, id DESC LIMIT ?`,
        )
        .all(String(personaId), String(channel), scopeFilter, safeLimit);
    }
    return rows.reverse().map((r) => ({
      id: r.id,
      personaId: r.persona_id,
      channel: r.channel,
      privacyScope: r.privacy_scope,
      peerId: r.peer_id,
      role: r.role,
      content: r.content,
      meta: safeJsonParse(r.meta_json, {}),
      createdAt: r.created_at,
    }));
  }

  searchMessages({ personaId, query, allowIntimate = false, limit = 8 }) {
    const safeLimit = Math.max(1, Math.min(50, Number(limit) || 8));
    const fts = buildFtsMatchQuery(query);
    if (!fts) return [];
    const sql = allowIntimate
      ? `SELECT m.* FROM messages_fts f
         JOIN messages m ON m.id = f.rowid
         WHERE messages_fts MATCH ? AND m.persona_id = ?
         ORDER BY m.created_at DESC LIMIT ?`
      : `SELECT m.* FROM messages_fts f
         JOIN messages m ON m.id = f.rowid
         WHERE messages_fts MATCH ? AND m.persona_id = ? AND m.privacy_scope != 'intimate'
         ORDER BY m.created_at DESC LIMIT ?`;
    let rows = [];
    try {
      rows = this.sqlite.prepare(sql).all(fts, String(personaId), safeLimit);
    } catch {
      rows = [];
    }
    if (!rows.length) {
      const likeTerm = `%${String(query || '').trim()}%`;
      const fbSql = allowIntimate
        ? `SELECT * FROM messages WHERE persona_id = ? AND content LIKE ? ORDER BY created_at DESC LIMIT ?`
        : `SELECT * FROM messages WHERE persona_id = ? AND privacy_scope != 'intimate' AND content LIKE ? ORDER BY created_at DESC LIMIT ?`;
      rows = this.sqlite.prepare(fbSql).all(String(personaId), likeTerm, safeLimit);
    }
    return rows.map((r) => ({
      id: r.id,
      personaId: r.persona_id,
      channel: r.channel,
      privacyScope: r.privacy_scope,
      role: r.role,
      content: r.content,
      createdAt: r.created_at,
    }));
  }

  getStats() {
    const count = (table, where = '') =>
      Number(this.sqlite.prepare(`SELECT COUNT(*) AS c FROM ${table} ${where}`).get().c || 0);
    return {
      personasActive: count('personas', "WHERE status = 'active'"),
      personasTotal: count('personas'),
      messagesTotal: count('messages'),
      knowledgeActive: count('knowledge_entries', "WHERE status = 'active'"),
      diaryTotal: count('diary_entries'),
      boardOpen: count('board_posts', "WHERE status = 'open'"),
      schedulesEnabled: count('schedules', 'WHERE enabled = 1'),
      goalsActive: count('goals', "WHERE status = 'active'"),
      foremanTasksOpen: count('foreman_tasks', "WHERE status IN ('queued','running','awaiting_owner_input')"),
      reflexionTotal: count('reflexion_notes'),
      hypothesesOpen: count('hypothesis_cards', "WHERE status = 'open'"),
      sharedToolsActive: count('shared_tools', "WHERE status = 'active'"),
      reflectionsTotal: count('reflections'),
    };
  }
}
