/**
 * Zero-dependency Parent-Child Chunking + Hybrid RRF Recall (CJK FTS5 + Optional Vector Embeddings)
 *
 * Works out-of-the-box with zero external dependencies using CJK bigram FTS5.
 * When an optional OpenAI-compatible or local Ollama `/embeddings` endpoint is configured,
 * fuses BM25/FTS5 rankings with cosine vector similarity via Reciprocal Rank Fusion (RRF).
 */

import { tokenizeForFts } from './zh.mjs';

export function splitParentChildChunks(text, { chunkSize = 480, overlap = 80 } = {}) {
  const clean = String(text || '').trim();
  if (!clean) return [];
  if (clean.length <= chunkSize) return [{ index: 0, text: clean }];
  const chunks = [];
  let start = 0;
  let index = 0;
  while (start < clean.length) {
    const end = Math.min(clean.length, start + chunkSize);
    chunks.push({ index: index++, text: clean.slice(start, end) });
    if (end >= clean.length) break;
    start = Math.max(0, end - overlap);
  }
  return chunks;
}

export function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const a = Number(vecA[i]) || 0;
    const b = Number(vecB[i]) || 0;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Reciprocal Rank Fusion (RRF) across ranked candidate lists.
 */
export function fuseRankingsRRF(rankedLists = [], { k = 60, limit = 8 } = {}) {
  const scores = new Map();
  const items = new Map();

  for (const list of rankedLists) {
    if (!Array.isArray(list)) continue;
    list.forEach((item, idx) => {
      const id = item?.id;
      if (id == null) return;
      const prev = scores.get(id) || 0;
      scores.set(id, prev + 1 / (k + idx + 1));
      if (!items.has(id)) items.set(id, item);
    });
  }

  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id, rrfScore]) => ({ ...items.get(id), rrfScore: Number(rrfScore.toFixed(6)) }));
}

export function createEmbeddingClient({ baseUrl = '', apiKey = '', model = '', fetchImpl = globalThis.fetch } = {}) {
  const cleanUrl = String(baseUrl || '').replace(/\/+$/, '');
  const enabled = Boolean(cleanUrl && model);

  async function embed(text, { timeoutMs = 8000 } = {}) {
    if (!enabled) return null;
    const headers = { 'content-type': 'application/json' };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    const res = await fetchImpl(`${cleanUrl}/embeddings`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, input: String(text || '').slice(0, 4000) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const vec = data?.data?.[0]?.embedding || data?.embedding || null;
    return Array.isArray(vec) ? vec : null;
  }

  return { enabled, embed };
}

/**
 * Lightweight hybrid scorer combining lexical bigram overlap with optional vector similarity.
 */
export function hybridRankCandidates({ query, queryVector = null, ftsHits = [], vectorCandidates = [], limit = 8 }) {
  const qTokens = new Set(tokenizeForFts(query).split(/\s+/).filter(Boolean));
  const lexicalList = ftsHits.map((item) => {
    const itemTokens = tokenizeForFts(`${item.title || ''} ${item.content || ''}`).split(/\s+/).filter(Boolean);
    let overlap = 0;
    for (const t of itemTokens) if (qTokens.has(t)) overlap++;
    return { ...item, lexicalOverlap: overlap };
  });

  if (!queryVector || !vectorCandidates.length) {
    return lexicalList.slice(0, limit);
  }

  const vectorList = vectorCandidates
    .map((c) => ({ ...c, vectorScore: cosineSimilarity(queryVector, c.embedding) }))
    .filter((c) => c.vectorScore > 0.15)
    .sort((a, b) => b.vectorScore - a.vectorScore)
    .slice(0, limit * 2);

  return fuseRankingsRRF([lexicalList, vectorList], { limit });
}
