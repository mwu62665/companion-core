/**
 * 0ms Dual-Layer Outbound Safety Gate
 *
 * Layer 1 (Deterministic Hard Gate - all channels):
 *   - Blocks private/intimate boundary leaks, API keys, private keys, cookies,
 *     internal tool names, and truncated tool-call JSON.
 *   - On external/public channels, additionally blocks PII (phone/email/ID),
 *     private/LAN/Tailscale IPs, host filesystem paths, internal architecture terms,
 *     and owner-configured custom privacy terms stored in local DB settings.
 *
 * Layer 2 (AI-Flavor Fast Filter - external/group channels only):
 *   - Flags overly long essays, numbered-list formatting, Markdown headings, and
 *     boilerplate assistant cliches so N1 can rewrite once naturally.
 */

export const OWNER_PRIVACY_TERMS_KEY = 'owner_privacy_terms';
export const MAX_OUTBOUND_RETRIES = 1;
export const EXTERNAL_GROUP_MAX_CHARS = 180;

const EXTERNAL_CHANNELS = new Set(['group', 'public', 'stranger', 'external']);

const SECRET_AND_INTERNAL_PATTERNS = Object.freeze([
  {
    code: 'intimate_leak',
    label: 'Restricted intimate boundary marker leaked',
    re: /intimate-daily-bridge|\[intimate\]|#private-room/i,
  },
  {
    code: 'secret_key',
    label: 'Secret key, private key, or credential leaked',
    re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|AIza[0-9A-Za-z_-]{20,}|Cookie\s*:\s*[^;\n]{8,}/i,
  },
  {
    code: 'internal_signal_leak',
    label: 'Internal brain/cerebellum function name leaked',
    re: /\b(?:ask_cerebellum|manage_schedule|read_collab_board|write_whisper|propose_update)\b/i,
  },
  {
    code: 'raw_json_leak',
    label: 'Truncated tool-call JSON leaked in reply body',
    re: /\{\s*"(?:action|tool_calls|privacy_scope|internal_only|wake_note)"\s*:/i,
  },
]);

const INTERNAL_ARCH_TERMS_RE = /\b(?:Cerebellum|System\s*Prompt|Model\s*Router|FTS5|SQLite\s*WAL|companion-core)\b/i;

const EXTERNAL_PII_PATTERNS = Object.freeze([
  { code: 'pii_phone', label: 'Possible phone number leaked', re: /(?<!\d)1[3-9]\d{9}(?!\d)/ },
  { code: 'pii_email', label: 'Possible email address leaked', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  {
    code: 'internal_ip',
    label: 'Private or loopback IP leaked',
    re: /\b(?:100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|127\.0\.0\.1(?::\d{2,5})?|localhost:\d{2,5})\b/i,
  },
  {
    code: 'host_path_leak',
    label: 'Host absolute filesystem path leaked',
    re: /(?:[A-Za-z]:\\(?:Users|Program Files|Windows)[^\s"'`]*|\/(?:home|Users)\/[A-Za-z0-9_.-]+\/[^\s"'`]*)/i,
  },
]);

const AI_FLAVOR_PATTERNS = Object.freeze([
  { code: 'ai_ordered_list', label: 'Numbered list formatting in casual chat', re: /(?:^|\n)\s*1[.、)]\s+\S+[\s\S]*?(?:\n)\s*2[.、)]\s+\S+/ },
  { code: 'ai_markdown_heading', label: 'Markdown heading in casual chat', re: /(?:^|\n)\s*#{1,4}\s+\S+/ },
  {
    code: 'ai_summary_cliche',
    label: 'Generic assistant boilerplate',
    re: /As an AI language model|I hope this helps|Feel free to ask|总而言之|综上所述|希望这能帮到你|作为(?:一个)?\s*AI/i,
  },
]);

export function loadOwnerPrivacyTerms(db) {
  if (!db || typeof db.getSetting !== 'function') return [];
  const raw = db.getSetting(OWNER_PRIVACY_TERMS_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => String(x || '').trim()).filter((x) => x.length >= 2);
}

export function saveOwnerPrivacyTerms(db, terms = []) {
  const clean = [
    ...new Set((Array.isArray(terms) ? terms : []).map((x) => String(x || '').trim()).filter((x) => x.length >= 2)),
  ];
  if (db && typeof db.setSetting === 'function') {
    db.setSetting(OWNER_PRIVACY_TERMS_KEY, clean);
  }
  return clean;
}

export function detectAiFlavor(text, { maxChars = EXTERNAL_GROUP_MAX_CHARS } = {}) {
  const body = String(text || '').trim();
  const hits = [];
  if (body.length > maxChars) {
    hits.push({ code: 'ai_essay_too_long', label: `Reply too long (${body.length} > ${maxChars} chars)` });
  }
  for (const rule of AI_FLAVOR_PATTERNS) {
    if (rule.re.test(body)) hits.push({ code: rule.code, label: rule.label });
  }
  return hits;
}

export function checkOutboundGate(
  text,
  { channel = 'companion', retryCount = 0, db = null, ownerPrivacyTerms = null } = {},
) {
  const body = String(text || '');
  const isExternal = EXTERNAL_CHANNELS.has(String(channel || 'companion').toLowerCase());
  const violations = [];

  for (const rule of SECRET_AND_INTERNAL_PATTERNS) {
    if (rule.re.test(body)) violations.push({ code: rule.code, label: rule.label, layer: 'security' });
  }

  if (isExternal) {
    if (INTERNAL_ARCH_TERMS_RE.test(body)) {
      violations.push({ code: 'internal_arch_leak', label: 'Internal architecture term leaked on external channel', layer: 'security' });
    }
    for (const rule of EXTERNAL_PII_PATTERNS) {
      if (rule.re.test(body)) violations.push({ code: rule.code, label: rule.label, layer: 'security' });
    }
    const customTerms = Array.isArray(ownerPrivacyTerms) ? ownerPrivacyTerms : loadOwnerPrivacyTerms(db);
    for (const term of customTerms) {
      if (term && body.toLowerCase().includes(term.toLowerCase())) {
        violations.push({ code: 'owner_privacy_term', label: 'Custom owner privacy term matched', layer: 'security' });
        break;
      }
    }
    for (const hit of detectAiFlavor(body)) {
      violations.push({ ...hit, layer: 'style' });
    }
  }

  if (!violations.length) {
    return { allowed: true, action: 'allow', violations: [] };
  }

  const canRetry = Number(retryCount) < MAX_OUTBOUND_RETRIES;
  return {
    allowed: false,
    action: canRetry ? 'rewrite' : 'drop',
    violations,
    rewriteInstruction: violations.map((v) => `- ${v.label} (${v.code})`).join('\n'),
  };
}
