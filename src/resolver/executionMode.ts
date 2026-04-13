/**
 * Execution Mode Resolver — the hero file.
 *
 * Given a feature manifest and a set of constraints (budget, wall time,
 * parallelism), decides whether to run tasks sequentially or in parallel
 * waves, and produces an ExecutionPlan with cost + time estimates.
 *
 * Algorithm:
 *   1. Evaluate every rule in ALL_RULES against the manifest + constraints.
 *   2. Filter to rules whose `applies` flag is true.
 *   3. Pick the highest-priority applicable rule.
 *   4. Build waves based on the chosen mode:
 *        - sequential: one task per wave, in dependency-topological order.
 *        - parallel:   topological waves of width <= maxParallel, where
 *                      each task lands in the earliest wave whose
 *                      dependencies have all been scheduled.
 *   5. Recompute concrete cost + minutes from the actual wave layout.
 */

import {
  type Constraints,
  type ExecutionPlan,
  type FeatureManifest,
  type Task,
  estimateTaskCostUSD,
} from "../types.js";
import { ALL_RULES, parallelMinutes, sequentialMinutes } from "./rules.js";

export function resolveExecutionMode(
  manifest: FeatureManifest,
  constraints: Constraints,
): ExecutionPlan {
  // 1-3. Evaluate rules and pick the winner.
  const evaluated = ALL_RULES.map((rule) => rule(manifest, constraints));
  const applicable = evaluated.filter((r) => r.applies);

  if (applicable.length === 0) {
    // Defensive fallback: should be unreachable since R5 always applies
    // when there are no dependencies and R1 covers the dependent case.
    throw new Error(
      "Resolver: no rules applied. This indicates a manifest the rule set does not cover.",
    );
  }

  const winner = applicable.reduce((best, cur) =>
    cur.priority > best.priority ? cur : best,
  );

  // 4. Build waves for the chosen mode.
  const waves =
    winner.mode === "sequential"
      ? buildSequentialWaves(manifest)
      : buildParallelWaves(manifest, constraints.maxParallel);

  // 5. Recompute concrete totals from actual waves.
  const totalEstimatedCostUSD = roundUSD(
    sumWaveCost(waves) * (winner.mode === "parallel" ? 1.1 : 1),
  );
  const totalEstimatedMinutes =
    winner.mode === "sequential"
      ? sequentialMinutes(manifest.tasks)
      : parallelMinutes(manifest.tasks, constraints.maxParallel);

  return {
    mode: winner.mode,
    waves,
    totalEstimatedCostUSD,
    totalEstimatedMinutes,
    ruleApplied: winner.name,
    reason: winner.reason,
  };
}

// ----------------------------------------------------------------------------
// Wave construction
// ----------------------------------------------------------------------------

function buildSequentialWaves(manifest: FeatureManifest): Task[][] {
  const ordered = topologicalSort(manifest.tasks);
  return ordered.map((t) => [t]);
}

function buildParallelWaves(
  manifest: FeatureManifest,
  maxParallel: number,
): Task[][] {
  const remaining = new Map(manifest.tasks.map((t) => [t.id, t]));
  const scheduled = new Set<string>();
  const waves: Task[][] = [];

  while (remaining.size > 0) {
    const ready = [...remaining.values()].filter((t) =>
      t.dependsOn.every((dep) => scheduled.has(dep)),
    );
    if (ready.length === 0) {
      throw new Error(
        `Cycle or missing dependency in manifest. Stuck on: ${[...remaining.keys()].join(", ")}`,
      );
    }
    const wave = ready.slice(0, maxParallel);
    waves.push(wave);
    for (const t of wave) {
      remaining.delete(t.id);
      scheduled.add(t.id);
    }
  }
  return waves;
}

function topologicalSort(tasks: Task[]): Task[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const visited = new Set<string>();
  const result: Task[] = [];

  function visit(id: string, stack: Set<string>) {
    if (visited.has(id)) return;
    if (stack.has(id)) {
      throw new Error(`Cycle detected in manifest at task '${id}'.`);
    }
    stack.add(id);
    const task = byId.get(id);
    if (!task) {
      throw new Error(`Task '${id}' references unknown dependency.`);
    }
    for (const dep of task.dependsOn) visit(dep, stack);
    stack.delete(id);
    visited.add(id);
    result.push(task);
  }

  for (const t of tasks) visit(t.id, new Set());
  return result;
}

function sumWaveCost(waves: Task[][]): number {
  let total = 0;
  for (const wave of waves) {
    for (const t of wave) total += estimateTaskCostUSD(t);
  }
  return total;
}

function roundUSD(n: number): number {
  return Math.round(n * 10000) / 10000;
}
