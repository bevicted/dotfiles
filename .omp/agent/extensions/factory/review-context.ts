import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { git, type FactoryRun } from "./git";

export const reviewOptions = { noContextFiles: true, rules: [], skills: [] };

export async function assertReviewPromptSafe(cwd: string) {
	const paths = [
		".omp/model-instructions",
		".omp/SYSTEM.md", ".omp/SYSTEM_TEMPLATE.md",
		".agent/SYSTEM.md", ".agent/SYSTEM_TEMPLATE.md",
		".agents/SYSTEM.md", ".agents/SYSTEM_TEMPLATE.md",
	];
	for (const path of paths) {
		const exists = await lstat(join(cwd, path)).then(() => true, error => {
			if (error.code === "ENOENT") return false;
			throw error;
		});
		if (exists) throw new Error(`Cannot independently review with candidate prompt input ${path}.`);
	}
}

export async function reviewContext(run: FactoryRun, cwd: string, agentDir: string, signal?: AbortSignal) {
	const paths = ["AGENTS.md", ".omp/AGENTS.md", ".omp/RULES.md"];
	const [listed, globalRules] = await Promise.all([
		git(cwd, ["ls-tree", "-r", "--name-only", run.base, "--", ...paths], signal),
		readFile(join(agentDir, "RULES.md"), "utf8").catch(error => {
			if (error.code === "ENOENT") return "";
			throw error;
		}),
	]);
	const present = new Set(listed.split("\n"));
	const files = await Promise.all(paths.filter(path => present.has(path)).map(async path => ({
		path: `${run.base}:${path}`,
		content: await git(cwd, ["show", `${run.base}:${path}`], signal),
	})));
	if (globalRules) files.unshift({ path: join(agentDir, "RULES.md"), content: globalRules });
	return files;
}
