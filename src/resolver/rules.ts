import {
  type Constraints,
  type ExecutionMode,
  type FeatureManifest,
  type Task,
  estimateTaskCostUSD,
} from "../types.js";

export interface RuleEstimate {
  costUSD: number;
  minutes: number;
}

export interface RuleResult {
  /** Stable rule name — also exposed in ExecutionPlan.ruleApplied. */
  name: string;
  /** Higher = more authoritative. Highest-scoring applicable rule wins. */
  priority: number;
  applies: boolean;
  mode: ExecutionMode;
  reason: string;
  estimate: RuleEstimate;
}

export type Rule = (
  manifest: FeatureManifest,
  constraints: Constraints,
) => RuleResult;

// ----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------

export function hasDependencies(manifest: FeatureManifest): boolean {
  return manifest.tasks.some((t) => t.dependsOn.length > 0);
}

export function sumCost(tasks: Task[]): number {
  return tasks.reduce((acc, t) => acc + estimateTaskCostUSD(t), 0);
}

export function sequentialMinutes(tasks: Task[]): number {
  return tasks.reduce((acc, t) => acc + t.estimatedMinutes, 0);
}

/**
 * Wall time when running in parallel waves of `width`.
 * Each wave's duration = max(estimatedMinutes) of tasks in the wave.
 */
export function parallelMinutes(tasks: Task[], width: number): number {
  if (tasks.length === 0) return 0;
  const w = Math.max(1, width);
  let total = 0;
  for (let i = 0; i < tasks.length; i += w) {
    const slice = tasks.slice(i, i + w);
    total += Math.max(...slice.map((t) => t.estimatedMinutes));
  }
  return total;
}

// ----------------------------------------------------------------------------
// Rules (each returns RuleResult; the resolver picks the highest-priority one)
// ----------------------------------------------------------------------------

/**
 * R1: If any task declares a dependsOn, the safest plan is sequential.
 * Highest priority — correctness beats speed.
 */
export const sequentialIfDependent: Rule = (manifest) => {
  const applies = hasDependencies(manifest);
  return {
    name: "sequential-if-dependent",
    priority: 100,
    applies,
    mode: "sequential",
    reason: applies
      ? "At least one task declares dependsOn; sequential execution preserves ordering."
      : "No declared dependencies between tasks.",
    estimate: {
      costUSD: sumCost(manifest.tasks),
      minutes: sequentialMinutes(manifest.tasks),
    },
  };
};

/**
 * R2: If estimated parallel cost exceeds budget, force sequential.
 * Parallel execution is modeled as having coordinator overhead (+10%).
 */
export const budgetForcesSequential: Rule = (manifest, constraints) => {
  const baseCost = sumCost(manifest.tasks);
  const parallelCostWithOverhead = baseCost * 1.1;
  const applies = parallelCostWithOverhead > constraints.maxBudgetUSD;
  return {
    name: "budget-forces-sequential",
    priority: 80,
    applies,
    mode: "sequential",
    reason: applies
      ? `Parallel cost ~$${parallelCostWithOverhead.toFixed(2)} exceeds budget $${constraints.maxBudgetUSD.toFixed(2)}; falling back to sequential.`
      : `Parallel cost ~$${parallelCostWithOverhead.toFixed(2)} fits inside budget $${constraints.maxBudgetUSD.toFixed(2)}.`,
    estimate: {
      costUSD: baseCost,
      minutes: sequentialMinutes(manifest.tasks),
    },
  };
};

/**
 * R3: If sequential wall time would exceed the deadline, prefer parallel.
 */
export const wallTimePrefersParallel: Rule = (manifest, constraints) => {
  const seqMin = sequentialMinutes(manifest.tasks);
  const applies = seqMin > constraints.maxWallTimeMin;
  return {
    name: "wall-time-prefers-parallel",
    priority: 60,
    applies,
    mode: "parallel",
    reason: applies
      ? `Sequential wall time ${seqMin}m exceeds limit ${constraints.maxWallTimeMin}m; parallel dispatch required.`
      : `Sequential wall time ${seqMin}m fits inside limit ${constraints.maxWallTimeMin}m.`,
    estimate: {
      costUSD: sumCost(manifest.tasks) * 1.1,
      minutes: parallelMinutes(manifest.tasks, constraints.maxParallel),
    },
  };
};

/**
 * R4: If estimated parallel cost fits comfortably under budget,
 * prefer parallel for latency wins.
 */
export const budgetFitsParallel: Rule = (manifest, constraints) => {
  const baseCost = sumCost(manifest.tasks);
  const parallelCostWithOverhead = baseCost * 1.1;
  const applies = parallelCostWithOverhead <= constraints.maxBudgetUSD * 0.8;
  return {
    name: "budget-fits-parallel",
    priority: 40,
    applies,
    mode: "parallel",
    reason: applies
      ? `Parallel cost ~$${parallelCostWithOverhead.toFixed(2)} fits comfortably under 80% of budget $${constraints.maxBudgetUSD.toFixed(2)}.`
      : `Parallel cost ~$${parallelCostWithOverhead.toFixed(2)} too close to budget cap to risk parallelism.`,
    estimate: {
      costUSD: parallelCostWithOverhead,
      minutes: parallelMinutes(manifest.tasks, constraints.maxParallel),
    },
  };
};

/**
 * R5: Default — independent tasks may run in parallel waves up to maxParallel.
 * Lowest priority; only fires when nothing more specific applies.
 */
export const parallelIfIndependent: Rule = (manifest, constraints) => {
  const applies = !hasDependencies(manifest);
  return {
    name: "parallel-if-independent",
    priority: 20,
    applies,
    mode: "parallel",
    reason: applies
      ? `All ${manifest.tasks.length} tasks are independent; defaulting to parallel waves of ${constraints.maxParallel}.`
      : "Cannot default to parallel — dependencies present.",
    estimate: {
      costUSD: sumCost(manifest.tasks) * 1.1,
      minutes: parallelMinutes(manifest.tasks, constraints.maxParallel),
    },
  };
};

export const ALL_RULES: Rule[] = [
  sequentialIfDependent,
  budgetForcesSequential,
  wallTimePrefersParallel,
  budgetFitsParallel,
  parallelIfIndependent,
];
