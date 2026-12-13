# Companion Core Architecture / 系统架构图

> Zero-dependency, local-first multi-persona AI companion & non-parametric self-learning kernel (`Node.js 24 ESM + node:sqlite WAL + CJK FTS5`).

---

## 1. System Layered Architecture / 全局分层架构

```mermaid
flowchart TB
  subgraph ENTRY["1. Entry & Security Perimeter / 入口与鉴权边界"]
    UI["Vanilla Web Console<br/>(Zero-Start Persona Studio)"]
    API["REST API /v1/*"]
    EXT["External / Public Channels<br/>(Group / Stranger)"]
    AUTH["auth.mjs · authorizeRequest<br/>(Localhost Cookie Handshake / Bearer)"]
    UI --> AUTH
    API --> AUTH
  end

  subgraph BRAIN["2. Dual-Brain & Native Signals / 主小脑与双原生信号"]
    ASM["assembler.mjs · Two-Stage Context Assembler<br/>Identity · Self Status · Goals · Methodology · Skills Dir · Reflexion"]
    N1["N1 Primary Brain<br/>(Deep Reasoning & Dialogue)"]
    SIG1["Signal 1 (Sync): ask_cerebellum<br/>N2 Fast Recall · Hop Limits (2/3/5) · Dedup"]
    SIG2["Signal 2 (Async): dispatch_foreman<br/>owner_vip vs autonomous · evo_write_mutex · Owner Checkpoint"]
    GATE["outbound-gate.mjs · 0ms Dual-Layer Safety Gate<br/>Secrets · Intimate · PII · Arch Terms · AI-Flavor (Max 1 Rewrite)"]

    AUTH --> ASM
    EXT -. "Hard-stripped:<br/>no ownerBond / no foreman / no system_arch" .-> ASM
    ASM --> N1
    N1 -- "Signal 1 (Sync): ask_cerebellum(action)<br/>2/3/5 hops · same-turn dedup" --> SIG1
    SIG1 -- "Compressed fact cards<br/>ephemeral turn injection · scope-filtered" --> N1
    N1 -- "Signal 2 (Async): dispatch_foreman" --> SIG2
    N1 --> GATE
  end

  subgraph GOV["3. Goal-Driven Autonomy & Governance / 目标驱动与治理层"]
    GOALS["goal-methodology-engine.mjs<br/>Living Plan Goals + Versioned Methodology (Propose/Review/Rollback)"]
    RHYTHM["wakeup-rhythm.mjs<br/>Peak/Valley Rhythm · Quiet Hours · H3a Wake Ledger"]
    ROUTER["model-router.mjs<br/>Zero-Token 3-Tier Router · 60/80/100% Quota Ladder"]
    RISK["autonomy-gates.mjs<br/>Deterministic T1/T2/T3 Classifier · Locked Paths · Canary Rollback"]
    SKILLS["skills-tools.mjs + self-arch-gateway.mjs<br/>Progressive Topic Skills · Trial->Active Tools · L0/L1/L2 Vision"]

    SIG1 <--> GOALS
    SIG1 <--> RHYTHM
    SIG1 <--> SKILLS
    SIG2 --> RISK
    SIG2 --> ROUTER
    RHYTHM --> ROUTER
  end

  subgraph LEARN["4. Four-in-One Non-Parametric Learning / 非参数化自我学习层"]
    REFLEX["Reflexion Mistake Ledger<br/>(Auto-logged on Gate Violations)"]
    AMEM["A-MEM Authority Superseding<br/>(owner_direct > evidence > verified > hearsay)"]
    HYP["Hypothesis Cards + Brier Calibration<br/>(Rolling Brier Skill Score)"]
    SLEEP["Memory Decay & Sleep Consolidation<br/>(Anti-Interrupt Deferral Ledger)"]

    GATE -. "On violation" .-> REFLEX
    REFLEX --> ASM
    SLEEP --> AMEM
  end

  subgraph STORE["5. Local Storage Engine / 本地零依赖存储层 (node:sqlite WAL)"]
    DB_MAIN[("SQLite WAL + CJK 2-Gram FTS5 + Optional RRF<br/>personas · goals · methodology_revisions · foreman_tasks<br/>knowledge_entries · board_posts · schedules · reflections")]
    DB_PRIV[("Strictly Isolated Partitions<br/>messages [intimate one-way isolation]<br/>diary_entries [kept whispers private]<br/>peer_impressions [isolated per peerKey]")]
  end

  SIG1 <--> DB_MAIN
  SIG1 <--> DB_PRIV
  GOALS <--> DB_MAIN
  LEARN <--> DB_MAIN
  ASM --> DB_PRIV
```

---

## 2. Goal-Driven Autonomy & Self-Scheduling Architecture / 目标驱动与自主唤醒结构图

```mermaid
flowchart TB
  subgraph TREE["1. Living Plan Goal Tree (goal-methodology-engine.mjs)"]
    LT["Long-Term Direction<br/>(Identity + Versioned Methodology vN)"]
    ST["Short-Term Milestones<br/>(Multi-day progress & dependencies)"]
    DY["Daily Goals (1-3 Concrete Targets)<br/>acceptanceCriteria + stopLoss + progressPct"]
    LT --> ST --> DY
  end

  subgraph ANCHORS["2. Daily Self-Scheduling Anchors"]
    A00["00:00 Daily Planning Anchor<br/>(24h anti-sleep floor · schedules valley heavy work)"]
    A22["22:30 Nightly Review + Sleep Consolidation<br/>(Evaluates goals & H3a yield · defers if owner chatting)"]
  end

  subgraph WAKE["3. Goal-Bound Wakeup & Multi-Source Triggers (wakeup-rhythm.mjs)"]
    ALM["Autonomous Alarms (manage_schedule)<br/>once/recurring · goalId + intentId + wake_note"]
    EVT["0-Token Event Wakeups<br/>@board notes · owner checkpoints · review回流"]
    RUN["Wakeup Execution Turn (N1 · 5 hops)<br/>Advance goal -> Log diary/KB -> Schedule next wakeup"]
    ALM --> RUN
    EVT --> RUN
  end

  subgraph GUARD["4. Peak/Valley Rhythm, Guardrails & H3a Wake Ledger"]
    PV["Peak (08:30-00:30, 6/day) vs Valley (00:30-08:30, 12/day)<br/>Quiet Hours (01:00-08:00): silent background work, no owner ping"]
    SAFE["4 Anti-Runaway Guardrails<br/>Interval >=10m · Daily caps · Urgent/VIP bypass · 60/80/100% quota"]
    H3A["H3a Wake Ledger (Ring 200)<br/>Weighted output (productive vs idle) -> feeds 22:30 review"]
  end

  DY --> A00
  DY --> ALM
  A00 --> ALM
  SAFE -. "Gates dispatch" .-> RUN
  RUN --> H3A
  H3A --> A22
```

---

## 3. Goal-Driven & Self-Learning Flywheel / 目标驱动与自我学习闭环

```mermaid
flowchart LR
  P["Daily Planning<br/>(Living Plan: 1-3 Goals<br/>with Acceptance & Stop-Loss)"]
  W["Goal-Bound Wakeup<br/>(goalId + Peak/Valley Budget<br/>+ H3a Wake Ledger)"]
  E["Execution<br/>(N1/N2 + Async Foreman<br/>+ Owner Checkpoints)"]
  F["Objective Feedback<br/>(Outbound Gate · Brier Settlement<br/>· Cross-Day Tool Proof · Yield)"]
  R["Nightly Reflection &<br/>Sleep Consolidation<br/>(Defers if Owner Chatting)"]
  M["Non-Parametric Upgrade<br/>(Reflexion Notes + A-MEM Supersede<br/>+ Methodology vN -> vN+1 / Rollback)"]

  P --> W --> E --> F --> R --> M --> P
```

---

## 3. Privacy & Security Isolation Boundaries / 隐私与安全硬隔离边界

| Boundary | Enforcement Layer | Guarantee |
|---|---|---|
| `intimate` Room | `src/db.mjs` + `src/assembler.mjs` | One-way isolation at SQLite `WHERE` & FTS5 query level; never flows into `daily` or external channels. |
| `kept` Whispers | `src/diary-engine.mjs` | Invisible to owner UI and external channels until explicitly shared by the persona. |
| External Channels | `src/cerebellum.mjs` + `src/assembler.mjs` | Strips `dispatch_foreman`, `system_arch`, `ownerBond`, private diaries, board notes, and `internalOnly` knowledge. |
| Outbound Replies | `src/outbound-gate.mjs` | 0ms deterministic check before emission; blocks secrets, PII, private IPs, internal tool/arch terms; logs violations to Reflexion. |
| Self-Evolution | `src/autonomy-gates.mjs` + `src/dispatcher.mjs` | Deterministic T1/T2/T3 classifier locks critical paths (`db.mjs`, `auth.mjs`, `outbound-gate.mjs`, `autonomy-gates.mjs`, `assembler.mjs`) to `NEEDS_OWNER`; `evo_write_mutex` serializes writes. |
