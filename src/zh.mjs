/**
 * Zero-dependency CJK 2-gram (bigram) tokenizer for SQLite FTS5 `unicode61`.
 *
 * SQLite's built-in unicode61 tokenizer treats contiguous CJK text as one long token,
 * breaking substring recall in Chinese/Japanese/Korean. Emitting overlapping 2-char
 * CJK bigrams alongside normalized ASCII/alphanumeric words makes FTS5 fast and
 * accurate for mixed CJK + English queries without any native extension.
 */

const CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;

export function tokenizeForFts(text) {
  const src = String(text || '').trim();
  if (!src) return '';

  const tokens = [];
  let cjkRun = '';
  let latinRun = '';

  const flushCjk = () => {
    if (!cjkRun) return;
    if (cjkRun.length === 1) {
      tokens.push(cjkRun);
    } else {
      for (let i = 0; i < cjkRun.length - 1; i++) {
        tokens.push(cjkRun.slice(i, i + 2));
      }
    }
    cjkRun = '';
  };

  const flushLatin = () => {
    if (!latinRun) return;
    tokens.push(latinRun.toLowerCase());
    latinRun = '';
  };

  for (const ch of src) {
    if (CJK_RE.test(ch)) {
      flushLatin();
      cjkRun += ch;
    } else if (/[A-Za-z0-9_]/.test(ch)) {
      flushCjk();
      latinRun += ch;
    } else {
      flushCjk();
      flushLatin();
    }
  }
  flushCjk();
  flushLatin();

  return tokens.join(' ');
}

export function buildFtsMatchQuery(query, { maxTerms = 10 } = {}) {
  const tokenized = tokenizeForFts(query);
  if (!tokenized) return '';
  const unique = [...new Set(tokenized.split(/\s+/).filter(Boolean))].slice(0, maxTerms);
  if (!unique.length) return '';
  return unique.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
}
