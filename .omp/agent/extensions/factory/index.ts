import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	discoverAgents,
	discoverContextFiles,
	getAgentDir,
	loadPromptTemplates,
	renderArgTemplate,
	runSubprocess,
	Settings,
	type ExtensionAgentRunContext,
	type ExtensionAPI,
	type ExtensionContext,
	type SubagentEventPayload,
} from "@oh-my-pi/pi-coding-agent";
import { cfgTaskMaxConcurrency } from "@oh-my-pi/pi-coding-agent/task/settings";
import { TASK_SUBAGENT_EVENT_CHANNEL } from "@oh-my-pi/pi-coding-agent/task/types";
import { EventBus } from "@oh-my-pi/pi-coding-agent/utils/event-bus";
import {
	assertCoordinator, assertWorktree, claimRun, createRun, createWorktree, git, loadRun,
	publishBranch, releaseRun, removeWorktree, worktreePath, type FactoryRun,
} from "./git";

const roles = [
	"worker", "researcher", "planner", "scout", "reviewer", "acceptance-reviewer", "api-reviewer",
	"simplification-reviewer", "adversarial-reviewer",
] as const;
type Role = (typeof roles)[number];
type Job = {
	id: string;
	jobId: string;
	tree: string;
	role: Role;
	tip: string;
	assignment: string;
	approval?: string;
	integration?: boolean;
	integrationAttempt?: number;
	state: "running" | "completed" | "failed" | "cancelled" | "interrupted";
	resultTip?: string;
	evidence?: string;
	verdict?: "pass" | "block";
	error?: string;
};
type Approval = { id: string; tip: string; accepted: boolean };
type ActiveRun = { run: FactoryRun; session: string; closing: boolean; busy: Set<string>; releasing?: Promise<void> };

const jobDir = (run: FactoryRun) => join(run.dir, "jobs");
const result = (text: string) => ({ content: [{ type: "text" as const, text }] });
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
const approvalFile = (run: FactoryRun, tree: string) => {
	worktreePath(run, tree);
	return join(run.dir, `approval-${tree}.json`);
};

function writeRecord(file: string, value: Job | Approval) {
	const temp = `${file}.tmp`;
	writeFileSync(temp, JSON.stringify(value) + "\n", { mode: 0o600 });
	renameSync(temp, file);
}

function jobs(run: FactoryRun): Job[] {
	return readdirSync(jobDir(run)).filter(file => file.endsWith(".job.json"))
		.map(file => JSON.parse(readFileSync(join(jobDir(run), file), "utf8")) as Job);
}

function approval(run: FactoryRun, tree: string, tip: string): Approval {
	const file = approvalFile(run, tree);
	const value: Approval | undefined = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
	if (!value?.accepted || value.tip !== tip) throw new Error(`No human approval for ${tree} at ${tip}.`);
	return value;
}

export default function factory(pi: ExtensionAPI) {
	const shared = join(homedir(), ".config", "agents");
	const active = new Map<string, ActiveRun>();
	const z = pi.zod;
	const id = z.string().describe("Factory run ID");
	const tree = z.string().describe("Recorded Factory worktree name, such as T1 or integration-main");
	const tip = z.string().describe("Exact full commit SHA");

	const session = (ctx: ExtensionContext) => {
		if (ctx.agent.kind !== "main") throw new Error("Factory is only available to its coordinator.");
		return ctx.sessionManager.getSessionId();
	};
	const leaseKey = (sessionId: string, run: FactoryRun) => `${sessionId}:${run.dir}`;
	async function owner(ctx: ExtensionContext, runId: string) {
		const sid = session(ctx);
		const run = await loadRun(ctx.cwd, runId);
		await assertCoordinator(run, ctx.cwd);
		const entry = active.get(leaseKey(sid, run));
		if (!entry || entry.closing) throw new Error(`Run /factory resume ${run.id} in its coordinator before dispatching.`);
		return entry;
	}

	async function release(entry: ActiveRun) {
		if (!entry.closing || entry.busy.size || jobs(entry.run).some(job => job.state === "running")) return;
		entry.releasing ??= releaseRun(entry.run, entry.session).then(() => {
			active.delete(leaseKey(entry.session, entry.run));
		});
		await entry.releasing;
	}

	async function onTrees<T>(entry: ActiveRun, names: string[], op: () => Promise<T>) {
		const running = jobs(entry.run).filter(job => job.state === "running");
		for (const name of names) {
			if (entry.closing || entry.busy.has(name) || running.some(job => job.tree === name)) {
				throw new Error(`Worktree ${name} is busy or Factory is paused.`);
			}
		}
		for (const name of names) entry.busy.add(name);
		try {
			return await op();
		} finally {
			for (const name of names) entry.busy.delete(name);
			await release(entry);
		}
	}

	pi.on("session_shutdown", async (_event, ctx) => {
		for (const entry of active.values()) {
			if (entry.session !== ctx.sessionManager.getSessionId()) continue;
			entry.closing = true;
			await release(entry);
		}
	});

	pi.registerCommand("factory", {
		description: "Plan, dispatch and review work in exact Git worktrees",
		handler: async (args, ctx) => {
			const sid = session(ctx);
			const input = args.trim();
			if (!input || input === "--help") {
				ctx.ui.notify("/factory [--coordinator-worktree] [--jobs N] [--skip-grill] <goal> | resume <id>", "info");
				return;
			}
			const resume = /^resume\s+(\S+)$/.exec(input);
			if (!resume && /^resume(?:\s|$)/.test(input)) throw new Error("Usage: /factory resume <id>");
			const coordinator = /^--coordinator-worktree(?:\s|$)/.test(input);
			const request = coordinator ? input.slice("--coordinator-worktree".length).trimStart() : input;
			if (!request) throw new Error("Supply the Factory goal after --coordinator-worktree.");
			const [template] = (await loadPromptTemplates({ cwd: ctx.cwd, agentDir: shared }))
				.filter(item => item.name === "factory" && item.source === "(user)");
			if (!template) throw new Error(`Shared Factory prompt not installed under ${shared}. Run make link.`);
			const run = resume ? await loadRun(ctx.cwd, resume[1]) : await createRun(ctx.cwd, request, coordinator);
			mkdirSync(jobDir(run), { recursive: true });
			if (coordinator) {
				await createWorktree(run, "coordinator", run.base);
			}
			if (run.coordinator && await git(ctx.cwd, ["rev-parse", "--show-toplevel"]) !== worktreePath(run, "coordinator")) {
				const cwd = worktreePath(run, "coordinator");
				ctx.ui.notify(`Factory ${run.id} is prepared. Start a fresh coordinator:\n\nomp --cwd ${quote(cwd)} ${quote(`/factory resume ${run.id}`)}`, "info");
				return;
			}
			await assertCoordinator(run, ctx.cwd);
			const key = leaseKey(sid, run);
			if (active.get(key)?.closing) throw new Error(`Factory ${run.id} is finishing its pause. Wait for its jobs before resuming.`);
			const claimed = await claimRun(run, sid);
			if (!active.has(key)) active.set(key, { run, session: sid, closing: false, busy: new Set() });
			if (claimed) for (const job of jobs(run)) {
				if (job.state === "running") writeRecord(join(jobDir(run), `${job.id}.job.json`), { ...job, state: "interrupted" });
			}
			const rendered = renderArgTemplate(template.content,
				[existsSync(join(run.dir, "PLAN.md")) ? `resume ${run.id}` : run.request], "/factory");
			pi.sendUserMessage(`${rendered}\n\n## OMP Factory binding\n\n` +
				`Run ID: ${run.id}\nOrigin: ${run.origin}\nPinned base: ${run.base}\nRecords: ${run.dir}\n` +
				`Worktrees: ${run.worktrees}\n\n` +
				`Use this already-created run and records directory; do not generate another run ID. ` +
				`Plan from the pinned base, not uncommitted files in the coordinator. ` +
				`Read files from that revision or from a clean Factory worktree. ` +
				`Use factory_worktree for exact detached task/integration checkouts and cleanup; do not use /wt, shell worktree add, or OMP managed isolation. ` +
				`Use factory_dispatch for every fresh specialist. Include the run, recorded tree name, exact current SHA and assignment. ` +
				`Use a clean detached planning worktree if a research specialist is needed before tasks. ` +
				`Use native wait and job cancellation; record the returned job ID and durable result path. ` +
				`Use factory_state on resume to reconcile job records with actual worktrees and refs before dispatching; interrupted is not a verdict or authorization to retry. ` +
				`Show the exact candidate and review evidence before calling factory_approve for interactive human approval. ` +
				`Dispatch adversarial review only after approval; an explicit PASS is required. Dispatch a worker with integration=true to run the plan's integration checks at the exact assembled tip, without changing it. ` +
				`After adjudicating the reviews and passing integration checks, use factory_publish to update the delivery ref. ` +
				`Do not publish behind a failing or inconclusive verdict. Do not edit or merge in the coordinator; assemble integrations in their worktrees. ` +
				`Use factory_state with pause=true once no more work should dispatch from this session, on pause or completion.`);
		},
	});

	pi.registerTool({
		name: "factory_state", label: "Factory state",
		description: "Read durable Factory jobs, or pause dispatch and release the run after active jobs settle.",
		parameters: z.object({ run: id, pause: z.boolean().optional() }),
		async execute(_id, args, _signal, _update, ctx) {
			const entry = await owner(ctx, args.run);
			if (args.pause) {
				entry.closing = true;
				await release(entry);
			}
			return result(JSON.stringify({ records: entry.run.dir, paused: entry.closing, jobs: jobs(entry.run) }, null, 2));
		},
	});

	pi.registerTool({
		name: "factory_worktree", label: "Factory worktree",
		description: "Create a clean detached Git worktree at the exact SHA, or remove a clean worktree whose tip is preserved on a branch.",
		parameters: z.object({ run: id, tree, tip, action: z.enum(["create", "remove"]) }),
		async execute(_id, args, signal, _update, ctx) {
			const entry = await owner(ctx, args.run);
			if (args.tree === "coordinator") throw new Error("The coordinator is not a task worktree.");
			return await onTrees(entry, [args.tree], async () => {
				if (args.action === "create") return result(await createWorktree(entry.run, args.tree, args.tip, signal));
				await removeWorktree(entry.run, args.tree, args.tip, signal);
				return result(`Removed ${args.tree} at ${args.tip}.`);
			});
		},
	});

	pi.registerTool({
		name: "factory_dispatch", label: "Factory specialist",
		description: "Start a fresh installed OMP specialist as a cancellable native job in the exact recorded Factory worktree.",
		parameters: z.object({ run: id, tree, tip, role: z.enum(roles), assignment: z.string().min(1),
			jobs: z.number().int().positive().default(3),
			integration: z.boolean().optional().describe("Worker verifies the assembled integration tip without changing it") }),
		async execute(_id, args, signal, _update, ctx) {
			const entry = await owner(ctx, args.run);
			const { run } = entry;
			const { startAgent, startAsyncJob } = ctx;
			if (!startAgent && !startAsyncJob) throw new Error("This OMP session does not support native background jobs.");
			if (args.tree === "coordinator") throw new Error("Dispatch requires a separate task or integration worktree.");
			if (args.integration && args.role !== "worker") throw new Error("Integration checks require a worker.");
			const cwd = await assertWorktree(run, args.tree, args.tip, signal);
			const [discovery, instructions, brief, global, settings] = await Promise.all([
				discoverAgents(getAgentDir()), discoverContextFiles(cwd),
				readFile(join(shared, "roles", `${args.role}.md`), "utf8"), readFile(join(shared, "AGENTS.md"), "utf8"),
				Settings.init({ cwd }),
			]);
			const installedPath = join(getAgentDir(), "agents", `${args.role}.md`);
			const installed = discovery.agents.find(agent => agent.name === args.role && agent.source === "user" && agent.filePath === installedPath);
			if (!installed) throw new Error(`Installed OMP user specialist ${args.role} was not found.`);
			const config = await settings.cloneForCwd(cwd);
			const context = `${global}\n\n${brief}\n\n` + instructions.map(file => `${file.path}:\n${file.content}`).join("\n\n");
			const records = jobs(run);
			const activeJobs = records.filter(job => job.state === "running");
			const capacity = cfgTaskMaxConcurrency.get(config);
			if (activeJobs.length >= Math.min(args.jobs, capacity || Infinity)) throw new Error("Factory concurrency limit reached.");
			if (entry.closing || entry.busy.has(args.tree) || activeJobs.some(job => job.tree === args.tree &&
				(job.tip !== args.tip || job.role === "worker" || args.role === "worker"))) {
				throw new Error(`Worktree ${args.tree} is busy or Factory is paused.`);
			}
			const approved = args.role === "adversarial-reviewer" ? approval(run, args.tree, args.tip).id : undefined;
			const job: Job = { id: `Factory${randomUUID().replaceAll("-", "").slice(0, 12)}`, jobId: "", tree: args.tree,
				role: args.role, tip: args.tip, assignment: args.assignment, approval: approved, integration: args.integration,
				integrationAttempt: args.integration ? records.length + 1 : undefined, state: "running" };
			const file = join(jobDir(run), `${job.id}.job.json`);
			const description = `${args.tree} ${args.role}`;
			const verdictFormat = args.integration
				? "\n\nRun the integration checks without changing the commit. Begin your final report with PASS if every required check passed, otherwise BLOCK, on its own line."
				: args.role === "adversarial-reviewer"
					? "\n\nBegin your final report with PASS on its own line if no concrete blocker remains, otherwise BLOCK on its own line."
					: "";
			const task = `Before editing, confirm your cwd, Git root and HEAD. Expected ${cwd} at ${args.tip}.\n\n${args.assignment}${verdictFormat}`;
			const runJob = async (jobId: string, signal: AbortSignal, progress: (text: string) => void, hub?: ExtensionAgentRunContext) => {
				job.jobId = jobId;
				const events = hub && new EventBus();
				if (hub && events) events.on(TASK_SUBAGENT_EVENT_CHANNEL, payload => {
					const { event } = payload as SubagentEventPayload;
					if (event.type !== "message_end") return;
					const { message } = event;
					if (message.role === "assistant" || message.role === "toolResult") hub.append(message);
				});
				try {
					writeRecord(file, job);
					await assertWorktree(run, args.tree, args.tip, signal);
					if (args.role === "worker") {
						const prior = approvalFile(run, args.tree);
						if (existsSync(prior)) writeRecord(prior, { id: randomUUID(), tip: args.tip, accepted: false });
					}
					let cleanup: Promise<void> | undefined;
					const report = await runSubprocess({
						// The Hub row and the executor each own their registry entry.
						cwd, worktree: cwd, agent: { ...installed, spawns: undefined }, id: `${job.id}Exec`, index: 0, context,
						task, description, settings: config, modelRegistry: ctx.modelRegistry,
						artifactsDir: jobDir(run), persistArtifacts: true, signal, keepAlive: false, eventBus: events,
						parentActiveProvider: ctx.model?.provider, enableIrc: false, enableMCP: false,
						preloadedExtensionPaths: [], preloadedCustomToolPaths: [], restrictToolNames: args.role !== "worker",
						onCleanupDeferred: promise => { cleanup = promise; },
						onProgress: status => {
							const text = status.recentOutput.join("\n") || status.lastIntent || status.currentTool;
							if (text) progress(text);
						},
					}).finally(async () => { await cleanup; });
					job.evidence = report.outputPath;
					signal.throwIfAborted();
					if (report.exitCode !== 0 || report.aborted || !job.evidence) {
						throw new Error(report.error || report.stderr || "Specialist did not produce durable evidence.");
					}
					if (verdictFormat) {
						const verdict = report.output.trimStart().split("\n", 1)[0].trim();
						if (verdict !== "PASS" && verdict !== "BLOCK") throw new Error("Missing explicit PASS or BLOCK verdict.");
						job.verdict = verdict === "PASS" ? "pass" : "block";
					}
					const after = await git(cwd, ["rev-parse", "HEAD"], signal);
					await assertWorktree(run, args.tree, args.role === "worker" && !args.integration ? after : args.tip, signal);
					job.resultTip = after;
					job.state = "completed";
					return `Factory ${description} at ${after}\nRecord: ${file}\n\n${report.output}`;
				} catch (error) {
					job.state = signal.aborted ? "cancelled" : "failed";
					job.error = error instanceof Error ? error.message : String(error);
					throw new Error(`Factory ${description}: ${job.error}. Record: ${file}`);
				} finally {
					events?.clear();
					writeRecord(file, job);
					await release(entry);
				}
			};
			// Reserve the tree and capacity before native Hub registration yields.
			writeRecord(file, job);
			try {
				const jobId = startAgent
					? (await startAgent({ name: job.id, agent: args.role, description: `${run.id} ${description}`, task },
						native => runJob(native.jobId, native.signal, native.setActivity, native))).jobId
					: startAsyncJob!(`${run.id} ${description}`,
						native => runJob(native.jobId, native.signal, text => { void native.reportProgress(text); }),
						{ intent: `Run ${args.role} in ${args.tree} at ${args.tip}` });
				return result(`Started native job ${jobId}. Record: ${file}`);
			} catch (error) {
				job.state = "failed";
				job.error = error instanceof Error ? error.message : String(error);
				writeRecord(file, job);
				await release(entry);
				throw new Error(`Factory could not dispatch ${args.role}: ${job.error}`);
			}
		},
	});

	pi.registerTool({
		name: "factory_approve", label: "Factory candidate approval",
		description: "Ask the human to approve or reject the exact candidate shown for a task; persist the verdict against that SHA.",
		approval: "write",
		parameters: z.object({ run: id, tree, tip, summary: z.string().min(1) }),
		async execute(_id, args, signal, _update, ctx) {
			const entry = await owner(ctx, args.run);
			if (!ctx.hasUI) throw new Error("Factory candidate approval requires an interactive OMP user.");
			return await onTrees(entry, [args.tree], async () => {
				await assertWorktree(entry.run, args.tree, args.tip, signal);
				const reviews = jobs(entry.run).filter(job => job.tree === args.tree && job.tip === args.tip && job.state === "completed");
				for (const role of ["acceptance-reviewer", "simplification-reviewer"]) {
					if (!reviews.some(job => job.role === role)) throw new Error(`Missing ${role} review of ${args.tree} at ${args.tip}.`);
				}
				const accepted = await ctx.ui.confirm(`Accept Factory ${args.tree} at ${args.tip}?`, args.summary);
				signal?.throwIfAborted();
				await assertWorktree(entry.run, args.tree, args.tip, signal);
				const file = approvalFile(entry.run, args.tree);
				writeRecord(file, { id: randomUUID(), tip: args.tip, accepted });
				return result(`${accepted ? "Accepted" : "Not accepted"}: ${args.tree} at ${args.tip}. Record: ${file}`);
			});
		},
	});

	pi.registerTool({
		name: "factory_publish", label: "Publish local Factory branch",
		description: "After passing integration checks and adjudicating review, advance only the Factory delivery branch from its expected old tip.",
		approval: "write",
		parameters: z.object({ run: id, tree, tip, deliverable: z.string(), previous: tip.nullable(),
			candidates: z.array(z.object({ tree, tip })).min(1) }),
		async execute(_id, args, signal, _update, ctx) {
			const entry = await owner(ctx, args.run);
			if (args.tree === "coordinator") throw new Error("Use a separate integration worktree.");
			if (args.candidates.some(candidate => candidate.tree === args.tree)) throw new Error("Use a separate integration worktree.");
			return await onTrees(entry, [args.tree, ...args.candidates.map(candidate => candidate.tree)], async () => {
				const runs = jobs(entry.run);
				for (const candidate of args.candidates) {
					const approved = approval(entry.run, candidate.tree, candidate.tip);
					const reviews = runs.filter(job => job.role === "adversarial-reviewer" && job.tree === candidate.tree &&
						job.tip === candidate.tip && job.approval === approved.id);
					if (!reviews.some(job => job.state === "completed" && job.verdict === "pass") ||
						reviews.some(job => job.state === "running" || job.verdict === "block")) {
						throw new Error(`Missing unblocked post-approval adversarial acceptance of ${candidate.tree} at ${candidate.tip}.`);
					}
				}
				const integration = runs.filter(job => job.integration && job.tree === args.tree && job.tip === args.tip);
				const latest = integration.reduce<Job | undefined>((last, job) =>
					(job.integrationAttempt ?? 0) > (last?.integrationAttempt ?? 0) ? job : last, undefined);
				// Pre-existing records have no attempt order; keep their original conservative gate until a rerun.
				const passed = latest ? latest.state === "completed" && latest.verdict === "pass"
					: integration.some(job => job.state === "completed" && job.verdict === "pass") &&
						!integration.some(job => job.verdict === "block");
				if (!passed) {
					throw new Error(`Missing unblocked integration PASS for ${args.tree} at ${args.tip}.`);
				}
				return result(await publishBranch(entry.run, args.deliverable, args.tree, args.tip, args.previous,
					args.candidates.map(item => item.tip), signal));
			});
		},
	});
}
