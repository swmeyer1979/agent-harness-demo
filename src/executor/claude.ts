/**
 * Claude executor — wraps @anthropic-ai/sdk for the `go` command.
 *
 * This is intentionally minimal. The point of the demo is the resolver,
 * not a production-grade agent runtime. The executor walks each wave of
 * the plan, dispatches one Claude call per task, and streams progress.
 *
 * Throws cleanly if ANTHROPIC_API_KEY is not set.
 */

import Anthropic from "@anthropic-ai/sdk";
import type { ExecutionPlan, Task } from "../types.js";

export interface ExecutorOptions {
  model?: string;
  /** Called once per task with status updates. */
  onProgress?: (event: ProgressEvent) => void;
}

export type ProgressEvent =
  | { kind: "wave-start"; waveIndex: number; tasks: Task[] }
  | { kind: "task-start"; task: Task }
  | { kind: "task-done"; task: Task; output: string }
  | { kind: "task-error"; task: Task; error: string }
  | { kind: "plan-done" };

const DEFAULT_MODEL = "claude-sonnet-4-5";

export async function executePlan(
  plan: ExecutionPlan,
  opts: ExecutorOptions = {},
): Promise<void> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error(
      "ANTHROPIC_API_KEY is not set. Export it before running `harness-demo go`, or use `harness-demo plan` to inspect the plan without making API calls.",
    );
  }

  const client = new Anthropic({ apiKey });
  const model = opts.model ?? DEFAULT_MODEL;
  const emit = opts.onProgress ?? (() => {});

  for (let waveIndex = 0; waveIndex < plan.waves.length; waveIndex++) {
    const wave = plan.waves[waveIndex]!;
    emit({ kind: "wave-start", waveIndex, tasks: wave });

    if (plan.mode === "parallel") {
      await Promise.all(
        wave.map((task) => runTask(client, model, task, emit)),
      );
    } else {
      for (const task of wave) {
        await runTask(client, model, task, emit);
      }
    }
  }

  emit({ kind: "plan-done" });
}

async function runTask(
  client: Anthropic,
  model: string,
  task: Task,
  emit: (event: ProgressEvent) => void,
): Promise<void> {
  emit({ kind: "task-start", task });
  try {
    const response = await client.messages.create({
      model,
      max_tokens: Math.max(256, task.estimatedTokensOut),
      messages: [
        {
          role: "user",
          content: `You are an autonomous agent inside a cost-aware execution harness. Execute the following task succinctly and report what you would do. Do not invent file changes.\n\nTask: ${task.description}`,
        },
      ],
    });
    const text = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === "text")
      .map((block) => block.text)
      .join("\n");
    emit({ kind: "task-done", task, output: text });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    emit({ kind: "task-error", task, error: message });
    throw err;
  }
}
