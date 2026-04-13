import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { resolveExecutionMode } from "../src/resolver/executionMode.js";
import {
  type Constraints,
  type FeatureManifest,
} from "../src/types.js";

const baseConstraints: Constraints = {
  maxBudgetUSD: 5,
  maxWallTimeMin: 60,
  maxParallel: 4,
};

function manifest(tasks: FeatureManifest["tasks"]): FeatureManifest {
  return { project: "test", tasks };
}

describe("resolveExecutionMode", () => {
  it("R1 sequential-if-dependent: any dependsOn forces sequential", () => {
    const m = manifest([
      {
        id: "a",
        description: "first",
        dependsOn: [],
        estimatedTokensIn: 1000,
        estimatedTokensOut: 500,
        estimatedMinutes: 5,
      },
      {
        id: "b",
        description: "second",
        dependsOn: ["a"],
        estimatedTokensIn: 1000,
        estimatedTokensOut: 500,
        estimatedMinutes: 5,
      },
    ]);
    const plan = resolveExecutionMode(m, baseConstraints);
    assert.equal(plan.mode, "sequential");
    assert.equal(plan.ruleApplied, "sequential-if-dependent");
    assert.equal(plan.waves.length, 2);
    assert.equal(plan.waves[0]![0]!.id, "a");
    assert.equal(plan.waves[1]![0]!.id, "b");
  });

  it("R2 budget-forces-sequential: tight budget falls back to sequential", () => {
    const m = manifest([
      {
        id: "a",
        description: "expensive",
        dependsOn: [],
        estimatedTokensIn: 200_000,
        estimatedTokensOut: 100_000,
        estimatedMinutes: 5,
      },
      {
        id: "b",
        description: "expensive",
        dependsOn: [],
        estimatedTokensIn: 200_000,
        estimatedTokensOut: 100_000,
        estimatedMinutes: 5,
      },
    ]);
    // Each task costs $0.6 + $1.5 = $2.1 → total $4.2 → parallel ~$4.62.
    // Set budget to $4.50 so parallel exceeds budget but sequential cost still relevant.
    const plan = resolveExecutionMode(m, { ...baseConstraints, maxBudgetUSD: 4.5, maxWallTimeMin: 1000 });
    assert.equal(plan.mode, "sequential");
    assert.equal(plan.ruleApplied, "budget-forces-sequential");
  });

  it("R3 wall-time-prefers-parallel: deadline beats budget comfort", () => {
    const m = manifest([
      {
        id: "a",
        description: "long",
        dependsOn: [],
        estimatedTokensIn: 1000,
        estimatedTokensOut: 500,
        estimatedMinutes: 40,
      },
      {
        id: "b",
        description: "long",
        dependsOn: [],
        estimatedTokensIn: 1000,
        estimatedTokensOut: 500,
        estimatedMinutes: 40,
      },
    ]);
    // Sequential = 80m > 60m limit → must go parallel.
    const plan = resolveExecutionMode(m, baseConstraints);
    assert.equal(plan.mode, "parallel");
    assert.equal(plan.ruleApplied, "wall-time-prefers-parallel");
    // 1 wave of 2 tasks since maxParallel=4
    assert.equal(plan.waves.length, 1);
    assert.equal(plan.waves[0]!.length, 2);
  });

  it("R4 budget-fits-parallel: comfortable budget prefers parallel", () => {
    const m = manifest([
      {
        id: "a",
        description: "cheap",
        dependsOn: [],
        estimatedTokensIn: 1000,
        estimatedTokensOut: 500,
        estimatedMinutes: 5,
      },
      {
        id: "b",
        description: "cheap",
        dependsOn: [],
        estimatedTokensIn: 1000,
        estimatedTokensOut: 500,
        estimatedMinutes: 5,
      },
    ]);
    const plan = resolveExecutionMode(m, baseConstraints);
    assert.equal(plan.mode, "parallel");
    assert.equal(plan.ruleApplied, "budget-fits-parallel");
  });

  it("R5 parallel-if-independent: fallback when no other rule fires", () => {
    // Scenario engineered so R4 (comfortable budget) does NOT fire but R5 does:
    // parallel cost is between 80% and 100% of budget.
    // 4 tasks × ($0.0030 in + $0.0075 out) = $0.042. parallel = $0.0462.
    // budget = $0.05 → 0.8*budget=$0.04. parallel cost ($0.0462) > $0.04 → R4 doesn't fire.
    // parallel cost ($0.0462) < budget ($0.05) → R2 doesn't fire. R5 fallback wins.
    const m = manifest(
      Array.from({ length: 4 }, (_, i) => ({
        id: `t${i}`,
        description: `task ${i}`,
        dependsOn: [],
        estimatedTokensIn: 1000,
        estimatedTokensOut: 500,
        estimatedMinutes: 5,
      })),
    );
    const plan = resolveExecutionMode(m, {
      maxBudgetUSD: 0.05,
      maxWallTimeMin: 60,
      maxParallel: 4,
    });
    assert.equal(plan.mode, "parallel");
    assert.equal(plan.ruleApplied, "parallel-if-independent");
    assert.equal(plan.waves.length, 1);
    assert.equal(plan.waves[0]!.length, 4);
  });

  it("respects maxParallel when building parallel waves", () => {
    const m = manifest(
      Array.from({ length: 7 }, (_, i) => ({
        id: `t${i}`,
        description: `task ${i}`,
        dependsOn: [],
        estimatedTokensIn: 1000,
        estimatedTokensOut: 500,
        estimatedMinutes: 5,
      })),
    );
    const plan = resolveExecutionMode(m, { ...baseConstraints, maxParallel: 3 });
    assert.equal(plan.mode, "parallel");
    // 7 tasks / 3 width = 3 waves (3, 3, 1).
    assert.equal(plan.waves.length, 3);
    assert.equal(plan.waves[0]!.length, 3);
    assert.equal(plan.waves[1]!.length, 3);
    assert.equal(plan.waves[2]!.length, 1);
  });
});
