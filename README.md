# Companion Core

> **Zero-dependency, local-first multi-persona AI companion & self-learning kernel** built on **Node.js 24 ESM** + built-in **`node:sqlite` (WAL + CJK FTS5)** + vanilla Web UI.
>
> **零外部依赖、本地优先的多人格 AI 伴侣与自演化内核** —— 基于 Node 24 原生 ESM + `node:sqlite`（WAL + 中文 2-gram FTS5）+ 原生单页控制台，无任何预置硬编码角色，开箱即可从零创建你自己的独立 AI 人格。

---

## System Architecture / 系统架构图

> Interactive high-res SVG/PNG exporter: open [`docs/architecture.html`](./docs/architecture.html) in any browser. Full breakdown: [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md).

```mermaid
flowchart TB
  UI["Web Console / REST API (/v1/*)"] --> AUTH["auth.mjs · authorizeRequest"]
  EXT["External / Public Channels"] -. "Hard-stripped:<br/>no ownerBond / foreman / system_arch" .-> ASM
  AUTH --> ASM["assembler.mjs · Two-Stage Context Assembler"]
  ASM --> N1["N1 Primary Brain (chat-engine.mjs)"]
  N1 <--> CERE["Signal 1 (Sync): ask_cerebellum (N2)<br/>Memory · KB · Skills · Goals · Rhythm · Board"]
  N1 --> FORE["Signal 2 (Async): dispatch_foreman<br/>owner_vip vs autonomous · Owner Checkpoints"]
  N1 --> GATE["outbound-gate.mjs · 0ms Safety Gate"]
  GATE -. "Violations -> Reflexion" .-> LEARN["Four-in-One Non-Parametric Learning<br/>Reflexion · A-MEM · Brier Hypotheses · Sleep Deferral"]
  FORE --> RISK["autonomy-gates.mjs (T1/T2/T3) + model-router.mjs (60/80/100% Quota)"]
  CERE <--> DB[("node:sqlite WAL + CJK 2-Gram FTS5<br/>+ One-Way Intimate / Kept Whisper Isolation")]
  LEARN <--> DB
  RISK <--> DB
```

---

## Core Architecture Pillars / 核心架构支柱

1. **Goal-Driven Living Plan & Versioned Methodology (`src/goal-methodology-engine.mjs`)**
   - Every persona maintains structured `daily` / `short_term` / `long_term` goals with objective `acceptanceCriteria`, `stopLoss`, and progress tracking, bound directly to autonomous wakeups (`goalId`).
   - Working **Methodology** is semantically versioned (`v1` → `v2` → `v3`...) with `propose → review/approve → activate → one-click rollback`, 60-minute proposal cooldown, and `ownerExpress` bypass.
2. **Dual Native Brain Signals (`ask_cerebellum` + `dispatch_foreman`)**
   - **N1 Primary Brain + N2 Cerebellum** split over any OpenAI-compatible API, with channel-tiered hop limits (`2` external / `3` private / `5` autonomous) and same-turn deduplication.
   - **Dual-Lane Async Foreman (`src/dispatcher.mjs`)**: `owner_vip` (never throttled) vs `autonomous` (quota-paced), `business` vs `system_evo` sandbox modes (`evo_write_mutex` serialized writes), and **`awaiting_owner_input`** human-in-the-loop checkpoints.
3. **Four-in-One Non-Parametric Self-Learning (`src/learning-feedback.mjs`, `src/knowledge-engine.mjs`)**
   - **Reflexion Mistake Ledger**: outbound gate violations and mistakes are logged automatically and injected into future context to prevent repeat errors.
   - **A-MEM Authority-Ranked Soft Superseding**: `owner_direct > primary_evidence > verified_source > external_hearsay` — higher-authority facts soft-supersede stale entries without hard-deleting history.
   - **Hypothesis Cards + Brier Calibration**: falsifiable predictions settled against outcomes with Brier score `(p - y)^2` and rolling Brier Skill Score.
   - **Memory Decay & Anti-Interrupt Sleep Consolidation**: soft score decay for stale non-owner notes, plus automatic consolidation deferral when the owner is actively chatting.
4. **Zero-Dependency CJK 2-Gram FTS5 & Hybrid RRF Recall (`src/zh.mjs`, `src/hybrid-recall.mjs`)**
   - Overlapping 2-character CJK bigram tokenizer fixes SQLite `unicode61` substring recall for Chinese/Japanese/Korean without native plugins, with optional Embedding + Reciprocal Rank Fusion (RRF).
5. **Progressive-Disclosure Topic Skills & Shared Tool Registry (`src/skills-tools.mjs`)**
   - `agentskills.io` YAML frontmatter + Markdown skills: System Prompt injects only a compact one-line directory, loading full bodies on demand via `read_skill`.
   - Shared tools start in `trial` and auto-promote to `active` only after verified success across `>= 2` distinct calendar days.
6. **Three-Layer Self-Architecture Vision (`src/self-arch-gateway.mjs`)**
   - On-demand `L0` boundary card / `L1` module handbook / `L2` sanitized runtime telemetry — always tagged `internalOnly: true` and hard-blocked on external channels.
7. **Strict Code-Level Privacy Isolation & Deterministic Risk Guards (`src/outbound-gate.mjs`, `src/autonomy-gates.mjs`, `src/relationship-cards.mjs`)**
   - One-way `intimate` room isolation at SQLite query & FTS5 level; `kept` whispers stay invisible to owner UI until shared; owner bond cards are stripped on external channels while peer impressions stay isolated per `peerKey`.
   - 0ms dual-layer outbound safety gate (blocks secrets, internal signals/arch terms, PII, private IPs, and custom owner privacy terms).
   - Deterministic **T1 / T2 / T3** risk classifier with constitutional locked paths (`db.mjs`, `auth.mjs`, `outbound-gate.mjs`, `autonomy-gates.mjs`, `assembler.mjs`) forced to `NEEDS_OWNER`, plus canary rollback hook.
8. **Zero-Token Model Router & Quota Pacer (`src/model-router.mjs`, `src/wakeup-rhythm.mjs`)**
   - Pure-math exploration quota ladder (`60%` stretch peak intervals 2x / `80%` pause peak non-urgent / `100%` halt autonomous; `owner_vip` exempt) + expiry-aware daily pacing + peak/valley rhythm & H3a wake ledger.

---

## Quick Start / 快速开始

**Requirements**: Node.js `>= 24.0.0` (zero `npm install` needed).

```bash
cp .env.example .env   # Add your OpenAI-compatible API key
npm start              # Open http://127.0.0.1:18890 and create your first persona from scratch
npm test               # Run full test suite + automated zero-privacy audit
```

---

## Project Layout / 目录结构

```text
src/
├── cli.mjs                     # CLI entrypoint (start / stats)
├── config.mjs                  # Zero-dependency .env & env config loader
├── zh.mjs                      # CJK 2-gram bigram tokenizer for SQLite FTS5
├── hybrid-recall.mjs           # Parent-child chunking + optional Vector RRF fusion
├── db.mjs                      # node:sqlite WAL + CJK FTS5 schema & isolated queries
├── persona-registry.mjs        # Zero-start persona CRUD & neutral starter templates
├── relationship-cards.mjs      # Owner bond cards & per-peer isolated impression cards
├── llm-client.mjs              # OpenAI-compatible N1/N2 client with tool calling
├── model-router.mjs            # Zero-token 3-tier router & 60/80/100% quota pacer
├── outbound-gate.mjs           # 0ms dual-layer outbound security & AI-flavor gate
├── autonomy-gates.mjs          # Deterministic T1/T2/T3 risk lock & canary rollback hook
├── knowledge-engine.mjs        # Three-tier KB + A-MEM authority soft superseding
├── diary-engine.mjs            # Diary & private whispers (kept -> shared)
├── collab-board.mjs            # Multi-persona & @owner collaboration board
├── wakeup-rhythm.mjs           # Autonomous wakeup, peak/valley rhythm & H3a ledger
├── goal-methodology-engine.mjs # Living Plan goals + versioned methodology propose/review/rollback
├── learning-feedback.mjs       # Reflexion, Brier hypothesis scoring, decay & sleep deferral
├── skills-tools.mjs            # Progressive-disclosure topic skills & trial->active tool registry
├── self-arch-gateway.mjs       # L0/L1/L2 progressive self-architecture vision (internal-only)
├── dispatcher.mjs              # Dual-lane async Foreman queue, evo mutex & owner checkpoints
├── cerebellum.mjs              # Unified ask_cerebellum executor & external channel filter
├── assembler.mjs               # Two-stage context assembler with strict privacy stripping
├── chat-engine.mjs             # Multi-hop N1/N2 runner (ask_cerebellum + dispatch_foreman)
├── auth.mjs                    # Localhost cookie handshake + Bearer token auth
└── server.mjs                  # Native node:http REST API + static Web console
skills/
└── structured-planning/SKILL.md
web/
├── index.html                  # Vanilla single-page console (zero build step)
├── styles.css
└── app.mjs
test/
├── core.test.mjs
├── engine.test.mjs
├── advanced-architecture.test.mjs
├── server.test.mjs
└── privacy-audit.test.mjs
```

---

## License

Released under the [MIT License](./LICENSE). Attribution required; free to use, modify, and distribute.
