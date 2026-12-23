import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertReviewPromptSafe, reviewContext, reviewOptions } from "../.omp/agent/extensions/factory/review-context";
import type { FactoryRun } from "../.omp/agent/extensions/factory/git";

const roots: string[] = [];
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Factory Test", GIT_AUTHOR_EMAIL: "factory@example.invalid",
  GIT_COMMITTER_NAME: "Factory Test", GIT_COMMITTER_EMAIL: "factory@example.invalid",
};
function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

test("review instructions come from the pinned base rather than the candidate", async () => {
  const root = await mkdtemp(join(tmpdir(), "factory-review-"));
  roots.push(root);
  const repo = join(root, "repo");
  const agentDir = join(root, "agent");
  await mkdir(join(repo, ".omp"), { recursive: true });
  await mkdir(agentDir);
  await writeFile(join(agentDir, "RULES.md"), "trusted global rules\n");
  await writeFile(join(repo, "AGENTS.md"), "base agents\n");
  await writeFile(join(repo, ".omp", "AGENTS.md"), "base omp agents\n");
  await writeFile(join(repo, ".omp", "RULES.md"), "base rules\n");
  git(repo, "init", "-q");
  git(repo, "add", ".");
  git(repo, "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const base = git(repo, "rev-parse", "HEAD");
  await writeFile(join(repo, "AGENTS.md"), "candidate agents\n");
  await writeFile(join(repo, ".omp", "AGENTS.md"), "candidate omp agents\n");
  await writeFile(join(repo, ".omp", "RULES.md"), "candidate rules\n");
  git(repo, "add", ".");
  git(repo, "-c", "commit.gpgsign=false", "commit", "-qm", "candidate");
  await assertReviewPromptSafe(repo);
  const context = await reviewContext({ base } as FactoryRun, repo, agentDir);
  expect(context.map(file => file.content.trim())).toEqual([
    "trusted global rules", "base agents", "base omp agents", "base rules",
  ]);
  expect(reviewOptions).toEqual({ noContextFiles: true, rules: [], skills: [] });
  await rm(join(agentDir, "RULES.md"));
  expect((await reviewContext({ base } as FactoryRun, repo, agentDir)).map(file => file.content.trim()))
    .toEqual(["base agents", "base omp agents", "base rules"]);
});

test("review rejects candidate native prompt inputs without rejecting instruction evidence", async () => {
  const root = await mkdtemp(join(tmpdir(), "factory-review-input-"));
  roots.push(root);
  for (const dir of [".omp", ".agent", ".agents"]) await mkdir(join(root, dir));
  await mkdir(join(root, ".omp", "model-instructions"));
  await writeFile(join(root, ".omp", "model-instructions", "marker.md"), "candidate marker");
  await expect(assertReviewPromptSafe(root)).rejects.toThrow(".omp/model-instructions");
  await rm(join(root, ".omp", "model-instructions"), { recursive: true });
  for (const path of [
    ".omp/SYSTEM.md", ".omp/SYSTEM_TEMPLATE.md",
    ".agent/SYSTEM.md", ".agent/SYSTEM_TEMPLATE.md",
    ".agents/SYSTEM.md", ".agents/SYSTEM_TEMPLATE.md",
  ]) {
    await writeFile(join(root, path), "candidate marker");
    await expect(assertReviewPromptSafe(root)).rejects.toThrow(path);
    await rm(join(root, path));
  }
  await writeFile(join(root, ".omp", "RULES.md"), "candidate evidence");
  await writeFile(join(root, "AGENTS.md"), "candidate evidence");
  await assertReviewPromptSafe(root);
});
