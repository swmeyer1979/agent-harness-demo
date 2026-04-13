import { z } from "zod";

/**
 * Hardcoded Sonnet pricing — see https://www.anthropic.com/pricing
 * Used by the resolver for cost estimation.
 */
export const PRICING = {
  inputPerMillion: 3,
  outputPerMillion: 15,
} as const;

export const TaskSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  dependsOn: z.array(z.string()).default([]),
  estimatedTokensIn: z.number().int().nonnegative(),
  estimatedTokensOut: z.number().int().nonnegative(),
  estimatedMinutes: z.number().nonnegative(),
});
export type Task = z.infer<typeof TaskSchema>;

export const FeatureManifestSchema = z.object({
  project: z.string().min(1),
  createdAt: z.string().optional(),
  tasks: z.array(TaskSchema).min(1),
});
export type FeatureManifest = z.infer<typeof FeatureManifestSchema>;

export const ConstraintsSchema = z.object({
  maxBudgetUSD: z.number().positive().default(5),
  maxWallTimeMin: z.number().positive().default(60),
  maxParallel: z.number().int().positive().default(4),
});
export type Constraints = z.infer<typeof ConstraintsSchema>;

export const ExecutionModeSchema = z.enum(["sequential", "parallel"]);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const ExecutionPlanSchema = z.object({
  mode: ExecutionModeSchema,
  waves: z.array(z.array(TaskSchema)),
  totalEstimatedCostUSD: z.number(),
  totalEstimatedMinutes: z.number(),
  ruleApplied: z.string(),
  reason: z.string(),
});
export type ExecutionPlan = z.infer<typeof ExecutionPlanSchema>;

export const SessionSchema = z.object({
  project: z.string(),
  startedAt: z.string(),
  plan: ExecutionPlanSchema,
  completedTaskIds: z.array(z.string()).default([]),
  status: z.enum(["pending", "running", "done", "failed"]).default("pending"),
});
export type Session = z.infer<typeof SessionSchema>;

/** Estimate cost for a single task using Sonnet pricing. */
export function estimateTaskCostUSD(task: Task): number {
  const inCost = (task.estimatedTokensIn / 1_000_000) * PRICING.inputPerMillion;
  const outCost =
    (task.estimatedTokensOut / 1_000_000) * PRICING.outputPerMillion;
  return inCost + outCost;
}
