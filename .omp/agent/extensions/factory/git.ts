import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export type FactoryRun = {
  id: string;
  origin: string;
  common: string;
  base: string;
  dir: string;
  worktrees: string;
  request: string;
  coordinator: boolean;
};

function rawGit(cwd: string, args: string[], signal?: AbortSignal, input?: string): Promise<string> {
  const { promise, resolve: resolvePromise, reject } = Promise.withResolvers<string>();
  const child = execFile("git", args, { cwd, signal, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) {
      if (stderr) error.message += `\n${stderr.trimEnd()}`;
      reject(error);
    } else {
      resolvePromise(stdout);
    }
  });
  // A command that exits before reading its input can close the pipe early.
  child.stdin?.on("error", () => {});
  child.stdin?.end(input);
  return promise;
}

export async function git(cwd: string, args: string[], signal?: AbortSignal, input?: string): Promise<string> {
  return (await rawGit(cwd, args, signal, input)).trim();
}

function exitCode(error: unknown): number | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "number" ? error.code : undefined;
}

function validId(id: string): boolean {
  return /^\d{8}-[0-9a-f]{8}$/.test(id);
}

function requireName(name: string): void {
  if (!/^(?:[a-z0-9]+(?:-[a-z0-9]+)*|T[0-9]+)$/.test(name)) throw new Error("Invalid worktree name");
}

async function repository(cwd: string, signal?: AbortSignal): Promise<{ root: string; common: string }> {
  const root = await realpath(await git(cwd, ["rev-parse", "--show-toplevel"], signal));
  const common = await realpath(await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal));
  return { root, common };
}

async function exactCommit(cwd: string, sha: string, signal?: AbortSignal): Promise<void> {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) throw new Error("Expected a full commit SHA");
  const actual = await git(cwd, ["rev-parse", "--verify", `${sha}^{commit}`], signal);
  if (actual !== sha) throw new Error("Expected an exact commit SHA");
}

async function requireAncestor(cwd: string, ancestor: string, tip: string, signal?: AbortSignal): Promise<void> {
  try {
    await git(cwd, ["merge-base", "--is-ancestor", ancestor, tip], signal);
  } catch (error) {
    if (exitCode(error) === 1) throw new Error("Commit is not an ancestor of tip");
    throw error;
  }
}

export async function createRun(cwd: string, request: string, coordinator: boolean, worktreeHome = join(homedir(), ".worktrees")): Promise<FactoryRun> {
  const { root, common } = await repository(cwd);
  const base = await git(root, ["rev-parse", "--verify", "HEAD^{commit}"]);
  await mkdir(worktreeHome, { recursive: true });
  const home = await realpath(worktreeHome);
  const id = `${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomBytes(4).toString("hex")}`;
  const dir = join(common, "factory", id);
  const run: FactoryRun = { id, origin: root, common, base, dir, worktrees: join(home, id), request, coordinator };
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir);
  const temporary = join(dir, "run.json.tmp");
  await writeFile(temporary, JSON.stringify(run, null, 2) + "\n", { flag: "wx" });
  await rename(temporary, join(dir, "run.json"));
  return run;
}

export async function loadRun(cwd: string, id: string): Promise<FactoryRun> {
  if (!validId(id)) throw new Error("Invalid run ID");
  const { common } = await repository(cwd);
  const dir = join(common, "factory", id);
  const run: FactoryRun = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
  if (!run || run.id !== id || run.common !== common || run.dir !== dir ||
      typeof run.origin !== "string" || !isAbsolute(run.origin) || resolve(run.origin) !== run.origin ||
      typeof run.worktrees !== "string" || !isAbsolute(run.worktrees) || resolve(run.worktrees) !== run.worktrees || basename(run.worktrees) !== id ||
      typeof run.request !== "string" || typeof run.coordinator !== "boolean" ||
      typeof run.base !== "string") throw new Error("Invalid run manifest");
  await exactCommit(cwd, run.base);
  return run;
}

export function worktreePath(run: FactoryRun, name: string): string {
  requireName(name);
  return join(run.worktrees, name);
}

export async function assertCoordinator(run: FactoryRun, cwd: string): Promise<void> {
  const { root, common } = await repository(cwd);
  const expected = run.coordinator ? worktreePath(run, "coordinator") : run.origin;
  if (root !== expected || common !== run.common) throw new Error("Invalid coordinator checkout");
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

export async function createWorktree(run: FactoryRun, name: string, base: string, signal?: AbortSignal): Promise<string> {
  const path = worktreePath(run, name);
  await exactCommit(run.origin, base, signal);
  await requireAncestor(run.origin, run.base, base, signal);
  await mkdir(run.worktrees, { recursive: true });
  if (await realpath(run.worktrees) !== run.worktrees || await pathExists(path)) throw new Error("Worktree path already exists or is not physical");
  await git(run.origin, ["worktree", "add", "--detach", "--", path, base], signal);
  return assertWorktree(run, name, base, signal);
}

export async function assertWorktree(run: FactoryRun, name: string, tip: string, signal?: AbortSignal): Promise<string> {
  const path = worktreePath(run, name);
  await exactCommit(run.origin, tip, signal);
  if (await realpath(path) !== path) throw new Error("Worktree path is not physical");
  const { root, common } = await repository(path, signal);
  if (root !== path || common !== run.common) throw new Error("Worktree does not belong to this run");
  const listing = await rawGit(run.origin, ["worktree", "list", "--porcelain", "-z"], signal);
  if (!listing.split("\0").includes(`worktree ${path}`)) throw new Error("Checkout is not a registered worktree");
  try {
    await git(path, ["symbolic-ref", "-q", "HEAD"], signal);
  } catch (error) {
    if (exitCode(error) !== 1) throw error;
    const head = await git(path, ["rev-parse", "--verify", "HEAD"], signal);
    if (head !== tip) throw new Error("Worktree HEAD does not match tip");
    if (await rawGit(path, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], signal)) throw new Error("Worktree is dirty");
    return path;
  }
  throw new Error("Worktree HEAD is not detached");
}

export async function removeWorktree(run: FactoryRun, name: string, tip: string, signal?: AbortSignal): Promise<void> {
  const path = await assertWorktree(run, name, tip, signal);
  const branches = await git(run.origin, ["for-each-ref", "--format=%(refname)", "--contains", tip, "refs/heads/"], signal);
  if (!branches) throw new Error("Worktree tip is not preserved by a local branch");
  if (await rawGit(path, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored"], signal)) {
    throw new Error("Worktree contains ignored content");
  }
  await git(run.origin, ["worktree", "remove", "--", path], signal);
}

async function readRef(cwd: string, ref: string): Promise<string | null> {
  try {
    return await git(cwd, ["rev-parse", "--verify", "--quiet", ref]);
  } catch (error) {
    if (exitCode(error) === 1) return null;
    throw error;
  }
}

function leaseRef(run: FactoryRun): string {
  if (!validId(run.id)) throw new Error("Invalid run ID");
  return `refs/factory/leases/${run.id}`;
}

async function leaseOwner(run: FactoryRun, oid: string): Promise<{ pid: number; session: string }> {
  const blob = await git(run.origin, ["cat-file", "blob", oid]);
  let value: unknown;
  try { value = JSON.parse(blob); } catch { throw new Error("Invalid run lease"); }
  if (typeof value !== "object" || value === null || !("pid" in value) || typeof value.pid !== "number" || !Number.isSafeInteger(value.pid) || value.pid <= 0 ||
      !("session" in value) || typeof value.session !== "string") throw new Error("Invalid run lease");
  return value as { pid: number; session: string };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error) {
      if (error.code === "ESRCH") return false;
      if (error.code === "EPERM") return true;
    }
    throw error;
  }
}

export async function claimRun(run: FactoryRun, session: string): Promise<boolean> {
  const ref = leaseRef(run);
  const old = await readRef(run.origin, ref);
  if (old) {
    const owner = await leaseOwner(run, old);
    if (owner.pid === process.pid && owner.session === session) return false;
    if (isAlive(owner.pid)) throw new Error(`Run is leased by process ${owner.pid}`);
  }
  const oid = await git(run.origin, ["hash-object", "-w", "--stdin"], undefined, JSON.stringify({ pid: process.pid, session }));
  await git(run.origin, ["update-ref", "--no-deref", ref, oid, old ?? "0".repeat(oid.length)]);
  return true;
}

export async function releaseRun(run: FactoryRun, session: string): Promise<void> {
  const ref = leaseRef(run);
  const old = await readRef(run.origin, ref);
  if (!old) return;
  const owner = await leaseOwner(run, old);
  if (owner.pid !== process.pid || owner.session !== session) return;
  await git(run.origin, ["update-ref", "--no-deref", "-d", ref, old]);
}

async function requireReviewedHistory(cwd: string, tip: string, reviewed: string[], signal?: AbortSignal): Promise<void> {
  const commits = await git(cwd, ["rev-list", "--parents", tip, "--not", ...reviewed], signal);
  if (!commits) return;
  for (const line of commits.split("\n")) {
    const [commit, ...parents] = line.split(" ");
    if (parents.length !== 2) throw new Error("Publication contains an unreviewed commit");
    let merged: string;
    try {
      merged = await git(cwd, ["merge-tree", "--write-tree", ...parents], signal);
    } catch (error) {
      if (exitCode(error) === 1) throw new Error("Publication contains a conflicted merge");
      throw error;
    }
    const tree = await git(cwd, ["rev-parse", `${commit}^{tree}`], signal);
    if (tree !== merged) throw new Error("Publication contains an altered merge");
  }
}

export async function publishBranch(run: FactoryRun, name: string, tree: string, tip: string, previous: string | null, candidates: string[], signal?: AbortSignal): Promise<string> {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) throw new Error("Invalid branch name");
  if (!candidates.length) throw new Error("At least one candidate is required");
  await assertWorktree(run, tree, tip, signal);
  for (const ancestor of [run.base, ...candidates, ...(previous !== null ? [previous] : [])]) {
    await exactCommit(run.origin, ancestor, signal);
    await requireAncestor(run.origin, ancestor, tip, signal);
  }
  await requireReviewedHistory(run.origin, tip, [run.base, ...candidates, ...(previous !== null ? [previous] : [])], signal);
  const branch = `factory/${run.id}/${name}`;
  const ref = `refs/heads/${branch}`;
  const listing = await rawGit(run.origin, ["worktree", "list", "--porcelain", "-z"], signal);
  if (listing.split("\0").includes(`branch ${ref}`)) throw new Error("Delivery branch is checked out");
  await git(run.origin, ["update-ref", "--no-deref", ref, tip, previous ?? "0".repeat(tip.length)], signal);
  return branch;
}
