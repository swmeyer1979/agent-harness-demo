#!/usr/bin/env node
/**
 * harness-demo CLI
 *
 *   harness-demo new <project-name>   scaffold .harness/manifest.json
 *   harness-demo plan                 print the execution plan
 *   harness-demo go                   execute the plan via Claude
 *   harness-demo status               print current run status
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Command } from "commander";
import { executePlan } from "./executor/claude.js";
import { resolveExecutionMode } from "./resolver/executionMode.js";
import {
  HARNESS_DIR,
  MANIFEST_PATH,
  readSession,
  writeSession,
} from "./session.js";
import {
  ConstraintsSchema,
  FeatureManifestSchema,
  type Constraints,
  type ExecutionPlan,
  type FeatureManifest,
} from "./types.js";

const program = new Command();

program
  .name("harness-demo")
  .description(
    "Cost-aware Claude execution framework — decides sequential vs. parallel agent dispatch under budget and time constraints.",
  )
  .version("0.1.0");

program
  .command("new")
  .description("Scaffold a new project with a sample manifest")
  .argument("<project-name>", "project name")
  .action(async (projectName: string) => {
    const dir = join(process.cwd(), HARNESS_DIR);
    await mkdir(dir, { recursive: true });

    const manifest: FeatureManifest = {
      project: projectName,
      createdAt: new Date().toISOString(),
      tasks: [
        {
          id: "scaffold",
          description: "Scaffold project structure and config files",
          dependsOn: [],
          estimatedTokensIn: 8_000,
          estimatedTokensOut: 4_000,
          estimatedMinutes: 6,
        },
        {
          id: "auth",
          description: "Implement basic auth (signup, login, JWT)",
          dependsOn: ["scaffold"],
          estimatedTokensIn: 30_000,
          estimatedTokensOut: 12_000,
          estimatedMinutes: 18,
        },
        {
          id: "users-api",
          description: "Build /users CRUD endpoints",
          dependsOn: ["scaffold"],
          estimatedTokensIn: 25_000,
          estimatedTokensOut: 10_000,
          estimatedMinutes: 14,
        },
        {
          id: "tests",
          description: "Write integration tests for auth + users",
          dependsOn: ["auth", "users-api"],
          estimatedTokensIn: 20_000,
          estimatedTokensOut: 8_000,
          estimatedMinutes: 12,
        },
      ],
    };

    await writeFile(
      join(process.cwd(), MANIFEST_PATH),
      JSON.stringify(manifest, null, 2),
      "utf8",
    );
    console.log(`Created ${MANIFEST_PATH} for project '${projectName}'.`);
    console.log("Next: harness-demo plan");
  });

program
  .command("plan")
  .description("Read the manifest and print the execution plan")
  .option("--budget <usd>", "max budget in USD", "5")
  .option("--wall-time <min>", "max wall time in minutes", "60")
  .option("--max-parallel <n>", "max parallel agents", "4")
  .option(
    "--manifest <path>",
    "path to manifest JSON",
    MANIFEST_PATH,
  )
  .action(async (opts: Record<string, string>) => {
    const manifest = await loadManifest(opts.manifest!);
    const constraints = parseConstraints(opts);
    const plan = resolveExecutionMode(manifest, constraints);
    printPlan(manifest, constraints, plan);
  });

program
  .command("go")
  .description("Execute the plan against Claude (requires ANTHROPIC_API_KEY)")
  .option("--budget <usd>", "max budget in USD", "5")
  .option("--wall-time <min>", "max wall time in minutes", "60")
  .option("--max-parallel <n>", "max parallel agents", "4")
  .option("--manifest <path>", "path to manifest JSON", MANIFEST_PATH)
  .action(async (opts: Record<string, string>) => {
    const manifest = await loadManifest(opts.manifest!);
    const constraints = parseConstraints(opts);
    const plan = resolveExecutionMode(manifest, constraints);
    printPlan(manifest, constraints, plan);

    await writeSession({
      project: manifest.project,
      startedAt: new Date().toISOString(),
      plan,
      completedTaskIds: [],
      status: "running",
    });

    console.log("\nExecuting plan...");
    const completed: string[] = [];

    try {
      await executePlan(plan, {
        onProgress: async (event) => {
          if (event.kind === "wave-start") {
            console.log(
              `\nWave ${event.waveIndex + 1}/${plan.waves.length} (${event.tasks.length} task${event.tasks.length === 1 ? "" : "s"}, ${plan.mode})`,
            );
          } else if (event.kind === "task-start") {
            console.log(`  -> ${event.task.id}: ${event.task.description}`);
          } else if (event.kind === "task-done") {
            completed.push(event.task.id);
            console.log(`  OK ${event.task.id}`);
            await writeSession({
              project: manifest.project,
              startedAt: new Date().toISOString(),
              plan,
              completedTaskIds: [...completed],
              status: "running",
            });
          } else if (event.kind === "task-error") {
            console.error(`  FAIL ${event.task.id}: ${event.error}`);
          } else if (event.kind === "plan-done") {
            console.log("\nPlan complete.");
          }
        },
      });
      await writeSession({
        project: manifest.project,
        startedAt: new Date().toISOString(),
        plan,
        completedTaskIds: completed,
        status: "done",
      });
    } catch (err) {
      await writeSession({
        project: manifest.project,
        startedAt: new Date().toISOString(),
        plan,
        completedTaskIds: completed,
        status: "failed",
      });
      throw err;
    }
  });

program
  .command("status")
  .description("Print progress of the current run")
  .action(async () => {
    const session = await readSession();
    if (!session) {
      console.log(`No session found. Run 'harness-demo go' first.`);
      return;
    }
    const total = session.plan.waves.reduce((acc, w) => acc + w.length, 0);
    const done = session.completedTaskIds.length;
    console.log(`Project:   ${session.project}`);
    console.log(`Status:    ${session.status}`);
    console.log(`Started:   ${session.startedAt}`);
    console.log(`Mode:      ${session.plan.mode}`);
    console.log(`Rule:      ${session.plan.ruleApplied}`);
    console.log(`Progress:  ${done}/${total} tasks complete`);
    if (done > 0) {
      console.log(`Completed: ${session.completedTaskIds.join(", ")}`);
    }
  });

// ----------------------------------------------------------------------------
// helpers
// ----------------------------------------------------------------------------

async function loadManifest(path: string): Promise<FeatureManifest> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    throw new Error(
      `Manifest not found at ${path}. Run 'harness-demo new <project>' first.`,
    );
  }
  return FeatureManifestSchema.parse(JSON.parse(raw));
}

function parseConstraints(opts: Record<string, string>): Constraints {
  return ConstraintsSchema.parse({
    maxBudgetUSD: Number(opts.budget),
    maxWallTimeMin: Number(opts.wallTime),
    maxParallel: Number(opts.maxParallel),
  });
}

function printPlan(
  manifest: FeatureManifest,
  constraints: Constraints,
  plan: ExecutionPlan,
): void {
  console.log(`Project:    ${manifest.project}`);
  console.log(`Tasks:      ${manifest.tasks.length}`);
  console.log(
    `Constraints: budget=$${constraints.maxBudgetUSD}, wall=${constraints.maxWallTimeMin}m, maxParallel=${constraints.maxParallel}`,
  );
  console.log("");
  console.log(`Mode:        ${plan.mode}`);
  console.log(`Rule applied: ${plan.ruleApplied}`);
  console.log(`Reason:      ${plan.reason}`);
  console.log(
    `Estimated:   $${plan.totalEstimatedCostUSD.toFixed(4)} / ${plan.totalEstimatedMinutes}m`,
  );
  console.log("");
  console.log("Waves:");
  plan.waves.forEach((wave, i) => {
    const ids = wave.map((t) => t.id).join(", ");
    console.log(`  ${i + 1}. [${ids}]`);
  });
}

program.parseAsync(process.argv).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
