# agent-harness-demo

**Cost-aware Claude execution framework — decides sequential vs. parallel agent dispatch under budget and time constraints.**

Most "AI agent" frameworks let you fire off Claude calls and pray. This one looks at your task list, your budget, and your deadline, then picks an execution strategy with a documented reason. The hero is a 5-rule resolver in `src/resolver/executionMode.ts` — about 150 LOC, fully unit-tested, no API key required to run.

> Not a fork. A focused public demo of the planning core from a larger private agent harness, rebuilt clean for resume reading.

---

## Decision flow

```mermaid
flowchart TB
    M[Feature Manifest<br/>tasks + deps + token estimates] --> R{Resolver}
    C[Constraints<br/>budget, wall time, max parallel] --> R

    R --> R1[R1 sequential-if-dependent<br/>priority 100]
    R --> R2[R2 budget-forces-sequential<br/>priority 80]
    R --> R3[R3 wall-time-prefers-parallel<br/>priority 60]
    R --> R4[R4 budget-fits-parallel<br/>priority 40]
    R --> R5[R5 parallel-if-independent<br/>priority 20]

    R1 --> P[Pick highest-priority<br/>applicable rule]
    R2 --> P
    R3 --> P
    R4 --> P
    R5 --> P

    P --> PLAN[ExecutionPlan<br/>waves + cost + minutes + ruleApplied]
```

Rules are scored, not chained. Every rule evaluates the manifest independently, then the highest-priority *applicable* rule wins. This makes the decision auditable: every plan carries a `ruleApplied` field so you can answer "why did it pick parallel?" without re-running anything.

## Runtime sequence

```mermaid
sequenceDiagram
    participant U as User
    participant CLI as harness-demo CLI
    participant RES as Resolver
    participant RULES as Rules (R1-R5)
    participant EX as Executor
    participant API as Claude API
    participant SES as session.json

    U->>CLI: harness-demo plan
    CLI->>RES: resolveExecutionMode(manifest, constraints)
    RES->>RULES: evaluate all rules
    RULES-->>RES: RuleResult[]
    RES-->>CLI: ExecutionPlan
    CLI-->>U: print plan

    U->>CLI: harness-demo go
    CLI->>RES: resolveExecutionMode(...)
    RES-->>CLI: ExecutionPlan
    CLI->>SES: write running session
    loop each wave
        CLI->>EX: executeWave(tasks)
        par task 1
            EX->>API: messages.create (task 1)
            API-->>EX: response (task 1)
        and task 2
            EX->>API: messages.create (task 2)
            API-->>EX: response (task 2)
        end
        EX-->>CLI: progress events
        CLI->>SES: update completedTaskIds
    end
    CLI-->>U: plan complete
```

## Why

Running a 20-step Claude project blind is expensive and slow. Naively parallelizing breaks dependencies and can blow your budget on coordination overhead. Naively sequentializing wastes wall time on independent work.

The interesting question isn't "how do I call Claude" — every framework solves that. The interesting question is **"given this manifest of work and these constraints, what's the cheapest strategy that still meets my deadline?"** That's a planning problem, and it deserves a planning component you can read, test, and reason about.

This demo isolates that component.

## Quick start

```bash
git clone https://github.com/swmeyer1979/agent-harness-demo
cd agent-harness-demo
npm install
npm test            # 6 resolver tests, no API key needed
npm run build

# Scaffold a sample manifest
node dist/src/cli.js new myproject

# Print the execution plan (no API calls)
node dist/src/cli.js plan
```

Sample `plan` output:

```text
Project:    myproject
Tasks:      4
Constraints: budget=$5, wall=60m, maxParallel=4

Mode:        sequential
Rule applied: sequential-if-dependent
Reason:      At least one task declares dependsOn; sequential execution preserves ordering.
Estimated:   $0.4090 / 50m

Waves:
  1. [scaffold]
  2. [auth]
  3. [users-api]
  4. [tests]
```

Try the independent example to see the parallel path:

```bash
node dist/src/cli.js plan --manifest examples/manifests/simple.json
```

```text
Mode:        parallel
Rule applied: budget-fits-parallel
Reason:      Parallel cost ~$0.13 fits comfortably under 80% of budget $5.00.
Estimated:   $0.1430 / 6m

Waves:
  1. [lint-config, ci-pipeline, readme-badges]
```

To actually dispatch against Claude:

```bash
export ANTHROPIC_API_KEY=sk-ant-...
node dist/src/cli.js go
node dist/src/cli.js status
```

## The resolver

| # | Rule | Priority | Fires when |
|---|---|---|---|
| R1 | `sequential-if-dependent` | 100 | Any task declares `dependsOn` |
| R2 | `budget-forces-sequential` | 80 | Estimated parallel cost (with 10% overhead) exceeds `maxBudgetUSD` |
| R3 | `wall-time-prefers-parallel` | 60 | Sequential wall time exceeds `maxWallTimeMin` |
| R4 | `budget-fits-parallel` | 40 | Parallel cost fits under 80% of budget — comfortable headroom |
| R5 | `parallel-if-independent` | 20 | Fallback: independent tasks default to parallel waves |

### Worked example

Manifest: 4 independent tasks, each ~$0.01, each ~5 minutes. Constraints: `budget=$0.05, wallTime=60m, maxParallel=4`.

Rule evaluation:

- R1: no dependencies → does not apply
- R2: parallel cost ~$0.046, budget $0.05 → does not apply
- R3: sequential wall time 20m, limit 60m → does not apply
- R4: parallel cost $0.046 vs 0.8 × $0.05 = $0.04 → **does not apply** (too close to cap)
- R5: independent → **applies, priority 20, wins by default**

Result: `mode=parallel`, 1 wave of 4 tasks, `ruleApplied=parallel-if-independent`. The plan tells you not just *what* will happen, but *which rule made the call*.

Now bump the budget to $5. R4 fires (priority 40), still parallel — but the reason changes from "fallback" to "comfortable headroom." Same plan shape, different audit trail.

## Architecture

```
src/
  cli.ts                  commander setup, 4 subcommands
  types.ts                zod schemas + Sonnet pricing constant
  session.ts              read/write .harness/session.json
  resolver/
    executionMode.ts      resolveExecutionMode() — the hero function
    rules.ts              5 named rules, each returns a RuleResult
  executor/
    claude.ts             @anthropic-ai/sdk wrapper, streams progress
test/
  resolver.test.ts        6 tests, one per rule + maxParallel coverage
examples/manifests/
  simple.json             3 independent tasks
  dependent.json          3 tasks with a linear chain
```

Design notes worth reading:

- **Rules are pure functions.** Each takes `(manifest, constraints)` and returns a `RuleResult`. No side effects, no mutation, trivial to test in isolation.
- **Scoring beats chaining.** A pipeline of `if/else` rules buries the precedence in code order. Scoring puts it on the rule itself, where it belongs.
- **Topological wave construction.** Parallel mode walks the dependency DAG and lands each task in the earliest wave whose deps are scheduled. Width is capped at `maxParallel`.
- **Cost is recomputed from waves.** The plan's final cost number isn't the rule's estimate — it's recomputed from the actual wave layout, then bumped 10% for parallel coordination overhead. The rule estimate is a tiebreaker, not the source of truth.
- **The executor is intentionally boring.** It walks waves, calls `messages.create` once per task, streams progress events, and persists session state. No retry logic, no token streaming, no tool use. The point is the planner.

## Stack

| | |
|---|---|
| Language | TypeScript 5.6, ESM, NodeNext |
| Runtime | Node 22+ |
| Deps | `@anthropic-ai/sdk`, `commander`, `zod` (3 total) |
| Tests | `node:test` + `node:assert`, no test framework |
| Validation | Zod schemas at every IO boundary |
| Pricing | Hardcoded Claude Sonnet ($3/M in, $15/M out) |

## Status

Demo / showcase. Not on npm. The resolver is real and tested; the executor is minimal. The full version powers a private agent harness that runs autonomous multi-day Claude projects with budget enforcement and session recovery.

## License

MIT — see [LICENSE](LICENSE) if present, otherwise the MIT terms in `package.json` apply.
