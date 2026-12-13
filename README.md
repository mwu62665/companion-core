# Companion Core

> [!IMPORTANT]
> **重要说明 / Disclaimer (Inspiration & Architecture Reference Only)**
>
> 由于原系统的部分模块在设计上强依赖于特定角色的专属职责与身份分工，在开源脱敏并剥离这些具体角色信息后，会导致部分系统模块之间的接线与完整业务闭环出现较大问题。**本仓库目前的源码非常粗糙，仅用于提供架构思路与灵感参考，不建议直接当作开箱即用的生产系统部署。**
>
> Some modules in the original private system were tightly coupled to specific personas' dedicated roles and identities. After stripping all persona-specific details for open-source release, wiring across several modules is intentionally incomplete or broken. **The current source code is rough and provided strictly for architectural inspiration and reference.**

> **架构思路与设计理念文档 / Architecture & Design Docs (Chinese)**：
> - [00 · 文档总览与项目说明](./docs/00-开源文档总览与项目介绍.md)
> - [01 · 自主性架构：目标驱动、自唤醒与大脑主观意识连续性](./docs/01-自主性架构：目标驱动、自唤醒与大脑主观意识连续性.md)
> - [02 · 主小脑分离架构：让大脑把握主控权，同时摆脱超长上下文泥潭](./docs/02-主小脑分离架构：让大脑把握主控权，同时摆脱超长上下文泥潭.md)
> - [03 · 自主学习的毛坯与开放难题：如何让 AI 自己制定反馈标准](./docs/03-自主学习的毛坯与开放难题：如何让 AI 自己制定反馈标准.md)
> - [04 · 安全边界与零依赖哲学：为什么隐私和刹车片必须写死在代码里](./docs/04-安全边界与零依赖哲学：为什么隐私和刹车片必须写死在代码里.md)

---

## System Architecture / 系统架构图

![Companion Core 全局分层架构图](./docs/Companion-Core-全局分层架构图.png)

![目标驱动与自主唤醒结构图](./docs/Companion-Core-目标驱动与自主唤醒结构图.png)

![目标驱动与自学习飞轮](./docs/Companion-Core-目标驱动与自学习飞轮.png)

> Interactive SVG/PNG viewer: [`docs/architecture.html`](./docs/architecture.html) · Mermaid spec: [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md).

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
