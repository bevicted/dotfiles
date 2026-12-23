import { afterEach, expect, test } from "bun:test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertCoordinator, assertWorktree, createRun, createWorktree, git,
  loadRun, publishBranch, removeWorktree, worktreePath,
} from "../.omp/agent/extensions/factory/git";

const roots: string[] = [];
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Factory Test",
  GIT_AUTHOR_EMAIL: "factory@example.invalid",
  GIT_COMMITTER_NAME: "Factory Test",
  GIT_COMMITTER_EMAIL: "factory@example.invalid",
};

function raw(cwd: string, args: string[], input?: string): string {
  return execFileSync("git", args, { cwd, env, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "factory-git-"));
  roots.push(root);
  const repo = join(root, "repo");
  const home = join(root, "worktrees");
  await mkdir(repo);
  raw(repo, ["init", "-q"]);
  raw(repo, ["config", "core.hooksPath", join(root, "no-hooks")]);
  await writeFile(join(repo, "tracked"), "base\n");
  raw(repo, ["add", "tracked"]);
  raw(repo, ["-c", "commit.gpgsign=false", "commit", "-qm", "base"]);
  return { root, repo: await realpath(repo), home, base: raw(repo, ["rev-parse", "HEAD"]) };
}

function commit(cwd: string, message: string): string {
  raw(cwd, ["add", "-A"]);
  raw(cwd, ["-c", "commit.gpgsign=false", "commit", "-qm", message]);
  return raw(cwd, ["rev-parse", "HEAD"]);
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("runs pin committed input and preserve the dirty invoking checkout", async () => {
  const { repo, home, base } = await fixture();
  await writeFile(join(repo, "tracked"), "staged\n");
  raw(repo, ["add", "tracked"]);
  await writeFile(join(repo, "tracked"), "working\n");
  await writeFile(join(repo, "untracked"), "private\n");
  const status = raw(repo, ["status", "--porcelain=v1"]);
  const index = raw(repo, ["show", ":tracked"]);
  const run = await createRun(repo, "implement feature", false, home);
  expect(run.base).toBe(base);
  expect(run.origin).toBe(repo);
  expect(run.common).toBe(await realpath(join(repo, ".git")));
  expect(run.dir).toBe(join(run.common, "factory", run.id));
  expect(run.worktrees).toBe(join(home, run.id));
  expect(run.request).toBe("implement feature");
  expect(run.coordinator).toBe(false);
  expect(run.id).toMatch(/^[a-zA-Z0-9_-]+$/);
  expect(JSON.parse(await readFile(join(run.dir, "run.json"), "utf8"))).toMatchObject(run);
  expect(await loadRun(repo, run.id)).toEqual(run);
  await assertCoordinator(run, repo);
  const tree = await createWorktree(run, "T1", base);
  expect(await readFile(join(tree, "tracked"), "utf8")).toBe("base\n");
  expect(raw(tree, ["status", "--porcelain=v1"])).toBe("");
  expect(await loadRun(tree, run.id)).toEqual(run);
  await expect(assertCoordinator(run, tree)).rejects.toThrow();
  expect(raw(repo, ["rev-parse", "HEAD"])).toBe(base);
  expect(raw(repo, ["status", "--porcelain=v1"])).toBe(status);
  expect(raw(repo, ["show", ":tracked"])).toBe(index);
  expect(await readFile(join(repo, "tracked"), "utf8")).toBe("working\n");
  expect(await readFile(join(repo, "untracked"), "utf8")).toBe("private\n");
  await expect(loadRun(repo, "../escape")).rejects.toThrow();
  const other = await fixture();
  await expect(loadRun(other.repo, run.id)).rejects.toThrow();
});

test("coordinator placement and worktree integrity are enforced", async () => {
  const { repo, home, base } = await fixture();
  const run = await createRun(repo, "coordinate", true, home);
  await expect(assertCoordinator(run, repo)).rejects.toThrow();
  const coordinator = await createWorktree(run, "coordinator", base);
  await assertCoordinator(run, coordinator);
  expect(await assertWorktree(run, "coordinator", base)).toBe(coordinator);
  expect(raw(coordinator, ["status", "--porcelain=v1"])).toBe("");
  for (const name of ["../escape", "/absolute", "UPPER", "a/b", "", "T1/../../x"]) {
    expect(() => worktreePath(run, name)).toThrow();
  }
  await expect(createWorktree(run, "coordinator", base)).rejects.toThrow();
  await expect(createWorktree(run, "T2", base.slice(0, 8))).rejects.toThrow();
  await expect(assertWorktree(run, "coordinator", base.slice(0, 8))).rejects.toThrow();
  await writeFile(join(coordinator, "untracked"), "dirty");
  await expect(assertWorktree(run, "coordinator", base)).rejects.toThrow();
  await expect(removeWorktree(run, "coordinator", base)).rejects.toThrow();
  await rm(join(coordinator, "untracked"));
  await writeFile(join(coordinator, "tracked"), "changed\n");
  await expect(assertWorktree(run, "coordinator", base)).rejects.toThrow();
  const changed = commit(coordinator, "coordinator change");
  await expect(assertWorktree(run, "coordinator", base)).rejects.toThrow();
  expect(await assertWorktree(run, "coordinator", changed)).toBe(coordinator);
  await expect(removeWorktree(run, "coordinator", changed)).rejects.toThrow();
  raw(repo, ["branch", "preserved", changed]);
  await removeWorktree(run, "coordinator", changed);
  expect(raw(repo, ["rev-parse", "preserved"])).toBe(changed);

  const other = await fixture();
  const expected = worktreePath(run, "T3");
  await mkdir(join(home, run.id), { recursive: true });
  await symlink(other.repo, expected);
  await expect(assertWorktree(run, "T3", base)).rejects.toThrow();
  await expect(createWorktree(run, "T3", base)).rejects.toThrow();
  await rm(expected);
  await mkdir(expected);
  raw(expected, ["init", "-q"]);
  await expect(assertWorktree(run, "T3", base)).rejects.toThrow();
});

test("removal preserves ignored local content without blocking publication", async () => {
  const { repo, home, base } = await fixture();
  await writeFile(join(repo, ".git", "info", "exclude"), "build/\n");
  const run = await createRun(repo, "deliver", false, home);
  const tree = await createWorktree(run, "T1", base);
  await mkdir(join(tree, "build"));
  const ignored = join(tree, "build", "local");
  await writeFile(ignored, "private\n");

  expect(await assertWorktree(run, "T1", base)).toBe(tree);
  await publishBranch(run, "delivery", "T1", base, null, [base]);
  await expect(removeWorktree(run, "T1", base)).rejects.toThrow("Worktree contains ignored content");
  expect(await readFile(ignored, "utf8")).toBe("private\n");

  await rm(join(tree, "build"), { recursive: true });
  await removeWorktree(run, "T1", base);
  await expect(realpath(tree)).rejects.toThrow();
});

test("a run invoked in a linked worktree records that checkout as its origin", async () => {
  const { root, repo, home, base } = await fixture();
  const linked = join(root, "linked");
  raw(repo, ["worktree", "add", "--detach", "--", linked, base]);
  const run = await createRun(linked, "linked origin", false, home);
  expect(run.origin).toBe(await realpath(linked));
  expect(run.common).toBe(await realpath(join(repo, ".git")));
  expect(await loadRun(repo, run.id)).toEqual(run);
  await assertCoordinator(run, linked);
  await expect(assertCoordinator(run, repo)).rejects.toThrow();
});

test("publication retains exact task and integration commits and enforces ancestry and CAS", async () => {
  const { repo, home, base } = await fixture();
  await writeFile(join(repo, "tracked"), "staged\n");
  raw(repo, ["add", "tracked"]);
  await writeFile(join(repo, "tracked"), "dirty\n");
  await writeFile(join(repo, "untracked"), "private\n");
  const status = raw(repo, ["status", "--porcelain=v1"]);
  const run = await createRun(repo, "deliver", false, home);
  const task = await createWorktree(run, "T1", base);
  await writeFile(join(task, "task"), "task\n");
  const taskTip = commit(task, "task");
  const integration = await createWorktree(run, "integration", taskTip);
  await writeFile(join(integration, "integration"), "integration\n");
  const integrated = commit(integration, "integrate");
  const ref = `factory/${run.id}/delivery`;
  await expect(publishBranch(run, "delivery", "integration", integrated, null, [])).rejects.toThrow();
  await expect(publishBranch(run, "../bad", "integration", integrated, null, [taskTip])).rejects.toThrow();
  await expect(publishBranch(run, "delivery", "integration", integrated, null, [base.slice(0, 8)])).rejects.toThrow();
  await expect(publishBranch(run, "delivery", "integration", integrated, null, [taskTip])).rejects.toThrow("unreviewed commit");
  expect(await publishBranch(run, "delivery", "integration", integrated, null, [integrated])).toBe(ref);
  expect(raw(repo, ["rev-parse", `refs/heads/${ref}`])).toBe(integrated);
  expect(raw(repo, ["merge-base", "--is-ancestor", taskTip, integrated])).toBe("");
  await expect(publishBranch(run, "delivery", "integration", integrated, null, [integrated])).rejects.toThrow();
  await writeFile(join(integration, "next"), "next\n");
  const next = commit(integration, "next");
  const sibling = await createWorktree(run, "T2", base);
  await writeFile(join(sibling, "sibling"), "sibling\n");
  const siblingTip = commit(sibling, "sibling");
  await expect(publishBranch(run, "delivery", "integration", next, integrated, [siblingTip])).rejects.toThrow();
  await expect(publishBranch(run, "delivery", "integration", next, base, [next])).rejects.toThrow();
  expect(raw(repo, ["rev-parse", `refs/heads/${ref}`])).toBe(integrated);
  expect(await publishBranch(run, "delivery", "integration", next, integrated, [next])).toBe(ref);
  expect(raw(repo, ["rev-parse", `refs/heads/${ref}`])).toBe(next);
  const checked = join(home, run.id, "checked-out");
  raw(repo, ["worktree", "add", "--", checked, ref]);
  await writeFile(join(integration, "last"), "last\n");
  const last = commit(integration, "last");
  await expect(publishBranch(run, "delivery", "integration", last, next, [last])).rejects.toThrow("checked out");
  expect(raw(repo, ["rev-parse", `refs/heads/${ref}`])).toBe(next);
  expect(raw(repo, ["rev-parse", "HEAD"])).toBe(base);
  expect(raw(repo, ["status", "--porcelain=v1"])).toBe(status);
  expect(raw(repo, ["show", ":tracked"])).toBe("staged");
  expect(await readFile(join(repo, "tracked"), "utf8")).toBe("dirty\n");
  expect(await readFile(join(repo, "untracked"), "utf8")).toBe("private\n");
  await removeWorktree(run, "T1", taskTip);
  expect(raw(repo, ["rev-parse", taskTip])).toBe(taskTip);
  await expect(removeWorktree(run, "T2", siblingTip)).rejects.toThrow();
});

test("publication permits only clean mechanical merges of reviewed histories", async () => {
  const { repo, home, base } = await fixture();
  const run = await createRun(repo, "merge delivery", false, home);
  const left = await createWorktree(run, "T1", base);
  await writeFile(join(left, "left"), "left\n");
  const leftTip = commit(left, "left");
  const right = await createWorktree(run, "T2", base);
  await writeFile(join(right, "right"), "right\n");
  const rightTip = commit(right, "right");
  const integration = await createWorktree(run, "integration", leftTip);
  raw(integration, ["-c", "commit.gpgsign=false", "merge", "--no-ff", "--no-commit", rightTip]);
  await writeFile(join(integration, "extra"), "unreviewed\n");
  const altered = commit(integration, "altered merge");
  await expect(publishBranch(run, "delivery", "integration", altered, null, [leftTip, rightTip])).rejects.toThrow("altered merge");

  raw(integration, ["reset", "--hard", leftTip]);
  raw(integration, ["-c", "commit.gpgsign=false", "merge", "--no-ff", "-m", "mechanical merge", rightTip]);
  const merged = raw(integration, ["rev-parse", "HEAD"]);
  const branch = await publishBranch(run, "delivery", "integration", merged, null, [leftTip, rightTip]);
  expect(raw(repo, ["rev-parse", `refs/heads/${branch}`])).toBe(merged);

  const conflictLeft = await createWorktree(run, "T3", base);
  await writeFile(join(conflictLeft, "tracked"), "left\n");
  const conflictLeftTip = commit(conflictLeft, "conflict left");
  const conflictRight = await createWorktree(run, "T4", base);
  await writeFile(join(conflictRight, "tracked"), "right\n");
  const conflictRightTip = commit(conflictRight, "conflict right");
  const conflictTree = raw(repo, ["rev-parse", `${conflictLeftTip}^{tree}`]);
  const conflictMerge = raw(repo, ["commit-tree", conflictTree, "-p", conflictLeftTip, "-p", conflictRightTip], "resolved\n");
  raw(integration, ["reset", "--hard", conflictMerge]);
  await expect(publishBranch(run, "conflict", "integration", conflictMerge, null, [conflictLeftTip, conflictRightTip])).rejects.toThrow("conflicted merge");
});

test("run manifests remain private with a permissive umask and on resume", async () => {
  const { repo, home } = await fixture();
  const previous = process.umask(0);
  let run;
  try {
    run = await createRun(repo, "private request", false, home);
  } finally {
    process.umask(previous);
  }
  const manifest = join(run.dir, "run.json");
  expect((await stat(run.dir)).mode & 0o777).toBe(0o700);
  expect((await stat(manifest)).mode & 0o777).toBe(0o600);
  const unrelated = join(run.dir, "user-file");
  await writeFile(unrelated, "user content", { mode: 0o644 });
  await chmod(run.dir, 0o755);
  await chmod(manifest, 0o644);
  await loadRun(repo, run.id);
  expect((await stat(run.dir)).mode & 0o777).toBe(0o700);
  expect((await stat(manifest)).mode & 0o777).toBe(0o600);
  expect((await stat(unrelated)).mode & 0o777).toBe(0o644);
});

test("OS leases exclude other sessions and recover after release or death", async () => {
  const { root, repo, home } = await fixture();
  const run = await createRun(repo, "lease fixture", false, home);
  const objects = raw(repo, ["cat-file", "--batch-all-objects", "--batch-check=%(objectname)"]);
  const extension = join(root, "lease-probe.ts");
  const modulePath = join(import.meta.dir, "../.omp/agent/extensions/factory/git.ts");
  await writeFile(extension, `
import { claimRun, releaseRun } from ${JSON.stringify(modulePath)};
import { createServer } from "node:net";
const run = JSON.parse(process.env.FIXTURE_RUN);
let held = false;
try { await claimRun(run, "one"); held = true; }
catch { console.log("LEASE_BUSY"); }
if (held) {
  if (await claimRun(run, "one")) throw new Error("same session reacquired");
  try { await claimRun(run, "two"); throw new Error("other session acquired"); }
  catch (e) { if (e.message === "other session acquired") throw e; }
  await releaseRun(run, "two");
  const gate = Promise.withResolvers();
  const server = createServer().listen(0, "127.0.0.1");
  process.once("SIGCONT", gate.resolve);
  console.log("LEASE_HELD");
  await gate.promise;
  server.close();
  await releaseRun(run, "one");
  console.log("LEASE_RELEASED");
}
export default function () {}
`);
  const children: ChildProcess[] = [];
  function start() {
    const childEnv = { PATH: process.env.PATH, HOME: root, XDG_CONFIG_HOME: join(root, "config"), FIXTURE_RUN: JSON.stringify(run) };
    const child = spawn("omp", ["--no-extensions", "--extension", extension, "--no-session", "--mode", "rpc", "--no-ui"],
      { env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
    children.push(child);
    let output = "";
    let errors = "";
    const waiters = new Map<string, () => void>();
    child.stdout!.on("data", chunk => {
      output += chunk.toString();
      for (const [text, resolve] of waiters) {
        if (output.includes(text)) { waiters.delete(text); resolve(); }
      }
    });
    child.stderr!.on("data", chunk => { errors += chunk.toString(); });
    const waitFor = (text: string) => {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      if (output.includes(text)) resolve();
      else {
        waiters.set(text, resolve);
        child.once("exit", (code, signal) => reject(new Error(`Probe exited before ${text}: ${code} ${signal} ${errors}`)));
      }
      return promise;
    };
    return { child, waitFor };
  }
  try {
    const first = start();
    await first.waitFor("LEASE_HELD");
    expect((await stat(join(run.dir, "lease.lock"))).mode & 0o777).toBe(0o600);
    const competing = start();
    await competing.waitFor("LEASE_BUSY");
    first.child.kill("SIGCONT");
    await first.waitFor("LEASE_RELEASED");
    const second = start();
    await second.waitFor("LEASE_HELD");
    const exited = once(second.child, "exit");
    second.child.kill("SIGKILL");
    await exited;
    const recovered = start();
    await recovered.waitFor("LEASE_HELD");
    recovered.child.kill("SIGCONT");
    await recovered.waitFor("LEASE_RELEASED");
    expect(raw(repo, ["for-each-ref", "--format=%(refname)", "refs/factory/leases/"])).toBe("");
    expect(raw(repo, ["cat-file", "--batch-all-objects", "--batch-check=%(objectname)"])).toBe(objects);
  } finally {
    const running = children.filter(child => child.exitCode === null && child.signalCode === null);
    const exits = running.map(child => once(child, "exit"));
    for (const child of running) child.kill();
    await Promise.all(exits);
  }
}, 30000);

test("git writes input to stdin and preserves errors", async () => {
  const { repo } = await fixture();
  const oid = await git(repo, ["hash-object", "-w", "--stdin"], undefined, "fixture blob\n");
  expect(await git(repo, ["cat-file", "blob", oid])).toBe("fixture blob");
  await expect(git(repo, ["cat-file", "-e", "not-a-real-object"])).rejects.toThrow();
});
