import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SKILLS_DIR = path.resolve(__dirname, '../skills');

/**
 * Progressive-Disclosure Topic Skills Index (agentskills.io YAML frontmatter + Markdown)
 * & Shared Tool Registry (trial -> active promotion after cross-day independent proof).
 */

const TOOL_NAME_RE = /^[a-z][a-z0-9_-]{1,47}$/;

function parseFrontmatter(markdown) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(String(markdown || ''));
  if (!m) return { meta: {}, body: String(markdown || '').trim() };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
    meta[key] = val;
  }
  return { meta, body: m[2].trim() };
}

export function listTopicSkills(skillsDir) {
  if (!skillsDir || !fs.existsSync(skillsDir)) return [];
  const entries = [];
  for (const ent of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
    const skillFile = path.join(skillsDir, ent.name, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;
    const raw = fs.readFileSync(skillFile, 'utf8');
    const { meta } = parseFrontmatter(raw);
    entries.push({
      slug: ent.name,
      name: meta.name || ent.name,
      description: meta.description || '',
      scope: meta.scope || 'shared',
    });
  }
  return entries.sort((a, b) => a.slug.localeCompare(b.slug));
}

export function readTopicSkill(skillsDir, slug) {
  const safeSlug = String(slug || '').replace(/[^a-z0-9_-]/gi, '');
  if (!safeSlug || !skillsDir) return null;
  const skillFile = path.join(skillsDir, safeSlug, 'SKILL.md');
  if (!fs.existsSync(skillFile)) return null;
  const raw = fs.readFileSync(skillFile, 'utf8');
  const { meta, body } = parseFrontmatter(raw);
  return {
    slug: safeSlug,
    name: meta.name || safeSlug,
    description: meta.description || '',
    scope: meta.scope || 'shared',
    content: body,
  };
}

/**
 * Compact one-line-per-skill index for progressive disclosure in System Prompt.
 */
export function formatCompactSkillsDirectory(skillsDir) {
  const list = listTopicSkills(skillsDir);
  if (!list.length) return '';
  return list.map((s) => `- ${s.slug}: ${s.description || s.name}`).join('\n');
}

// ---- Shared Tool Registry (trial -> active promotion) ----

function hydrateTool(row) {
  if (!row) return null;
  return {
    name: row.name,
    authorId: row.author_id,
    description: row.description,
    scope: row.scope,
    inputSchema: (() => {
      try {
        return JSON.parse(row.input_schema_json);
      } catch {
        return {};
      }
    })(),
    status: row.status,
    successDays: (() => {
      try {
        return JSON.parse(row.success_days_json);
      } catch {
        return [];
      }
    })(),
    usageCount: Number(row.usage_count) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function registerSharedTool(
  db,
  { name, authorId = 'owner', description, scope = 'internal', inputSchema = {}, status = 'trial' },
) {
  const cleanName = String(name || '').trim().toLowerCase();
  if (!TOOL_NAME_RE.test(cleanName)) {
    throw new Error('Tool name must match /^[a-z][a-z0-9_-]{1,47}$/');
  }
  const cleanDesc = String(description || '').trim().slice(0, 400);
  if (!cleanDesc) throw new Error('Tool description is required');

  const safeScope = ['internal', 'shared', 'external_safe'].includes(scope) ? scope : 'internal';
  const safeStatus = ['trial', 'active', 'deprecated'].includes(status) ? status : 'trial';
  const now = Date.now();

  db.sqlite
    .prepare(
      `INSERT INTO shared_tools(name, author_id, description, scope, input_schema_json, status, success_days_json, usage_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '[]', 0, ?, ?)
       ON CONFLICT(name) DO UPDATE SET
         description = excluded.description,
         scope = excluded.scope,
         input_schema_json = excluded.input_schema_json,
         status = excluded.status,
         updated_at = excluded.updated_at`,
    )
    .run(cleanName, String(authorId), cleanDesc, safeScope, JSON.stringify(inputSchema || {}), safeStatus, now, now);

  return hydrateTool(db.sqlite.prepare('SELECT * FROM shared_tools WHERE name = ?').get(cleanName));
}

export function listSharedTools(db, { includeTrial = true, externalOnly = false } = {}) {
  const clauses = ["status != 'deprecated'"];
  if (!includeTrial) clauses.push("status = 'active'");
  if (externalOnly) clauses.push("scope = 'external_safe'");
  return db.sqlite
    .prepare(`SELECT * FROM shared_tools WHERE ${clauses.join(' AND ')} ORDER BY status ASC, name ASC`)
    .all()
    .map(hydrateTool);
}

/**
 * Record verified tool success; promotes `trial` -> `active` automatically once verified
 * across >= 2 distinct calendar days (prevents same-day self-promotion gaming).
 */
export function recordToolSuccess(db, { name, dayKey = new Date().toISOString().slice(0, 10) }) {
  const row = db.sqlite.prepare('SELECT * FROM shared_tools WHERE name = ?').get(String(name));
  if (!row) throw new Error(`Tool "${name}" not found`);
  const tool = hydrateTool(row);
  const days = new Set(tool.successDays);
  days.add(String(dayKey));
  const nextDays = [...days].sort();
  const promoted = tool.status === 'trial' && nextDays.length >= 2;
  const nextStatus = promoted ? 'active' : tool.status;

  db.sqlite
    .prepare('UPDATE shared_tools SET success_days_json = ?, usage_count = usage_count + 1, status = ?, updated_at = ? WHERE name = ?')
    .run(JSON.stringify(nextDays), nextStatus, Date.now(), tool.name);

  return { tool: hydrateTool(db.sqlite.prepare('SELECT * FROM shared_tools WHERE name = ?').get(tool.name)), promoted };
}
