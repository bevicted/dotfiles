import { expect, test } from "bun:test";
import { latestAttemptPassed, nextAttempt } from "../.omp/agent/extensions/factory/attempts";

for (const kind of ["integration", "review"] as const) {
  const base = kind === "integration"
    ? { tree: "T1", tip: "abc", role: "worker", integration: true }
    : { tree: "T1", tip: "abc", role: "adversarial-reviewer", approval: "approval1" };
  const gate = kind === "integration"
    ? { tree: "T1", tip: "abc", integration: true as const }
    : { tree: "T1", tip: "abc", approval: "approval1" };
  const pass = { ...base, attempt: 1, state: "completed", verdict: "pass" };

  test(`${kind}: only the latest matching attempt can authorize publication`, () => {
    const block = { ...pass, attempt: 2, verdict: "block" };
    expect(latestAttemptPassed([pass, block], gate)).toBe(false);
    expect(latestAttemptPassed([block, { ...pass, attempt: 3 }], gate)).toBe(true);
    for (const state of ["running", "failed", "cancelled", "interrupted"]) {
      expect(latestAttemptPassed([pass, { ...base, attempt: 2, state }], gate)).toBe(false);
    }
    expect(latestAttemptPassed([pass, { ...pass, attempt: 2, state: "failed" }], gate)).toBe(false);
    expect(latestAttemptPassed([pass, { ...pass, attempt: 1 }], gate)).toBe(false);
    expect(latestAttemptPassed([pass, { ...pass, attempt: 2, tree: "T2", verdict: "block" }], gate)).toBe(true);
    expect(latestAttemptPassed([pass, { ...pass, attempt: 2, tip: "def", verdict: "block" }], gate)).toBe(true);
    if (kind === "review") {
      expect(latestAttemptPassed([pass, { ...pass, attempt: 2, approval: "approval2", verdict: "block" }], gate)).toBe(true);
      expect(latestAttemptPassed([pass], { tree: "T1", tip: "abc", approval: "approval2" })).toBe(false);
    }
  });

  test(`${kind}: unordered legacy records require a fresh ordered run`, () => {
    const legacy = { ...base, state: "completed", verdict: "pass" };
    expect(latestAttemptPassed([legacy], gate)).toBe(false);
    expect(latestAttemptPassed([legacy, { ...base, attempt: 1, state: "failed" }], gate)).toBe(false);
    expect(latestAttemptPassed([legacy, pass], gate)).toBe(true);
  });
}

test("legacy integration order is preserved only when unambiguous", () => {
  const gate = { tree: "T1", tip: "abc", integration: true as const };
  const legacy = { tree: "T1", tip: "abc", role: "worker", integration: true, state: "completed", verdict: "pass" };
  const first = { ...legacy, integrationAttempt: 2 };
  const second = { ...legacy, integrationAttempt: 5, verdict: "block" };
  expect(latestAttemptPassed([second, first], gate)).toBe(false);
  expect(latestAttemptPassed([second, { ...first, integrationAttempt: 6 }], gate)).toBe(true);
  expect(latestAttemptPassed([first, legacy], gate)).toBe(false);
  expect(latestAttemptPassed([first, { ...second, integrationAttempt: 2 }], gate)).toBe(false);
  expect(nextAttempt([first, second])).toBe(6);
  expect(latestAttemptPassed([first, legacy, { ...legacy, attempt: 3, state: "interrupted" }], gate)).toBe(false);
  expect(latestAttemptPassed([first, legacy, { ...legacy, attempt: 3 }], gate)).toBe(true);
});

test("attempt reservations advance past both legacy and current orders", () => {
  const record = { tree: "T", tip: "abc", role: "worker", state: "completed" };
  expect(nextAttempt([])).toBe(1);
  expect(nextAttempt([{ ...record, integrationAttempt: 12 }, { ...record, attempt: 8 }])).toBe(13);
  expect(() => nextAttempt([{ ...record, attempt: 0 }])).toThrow();
  expect(() => nextAttempt([{ ...record, attempt: Number.MAX_SAFE_INTEGER }])).toThrow();
});
