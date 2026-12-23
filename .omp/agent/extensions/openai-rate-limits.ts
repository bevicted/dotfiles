import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";

const PROVIDER = "openai-codex";
const STATUS = "openai-rate-limits";
const PLAN_WINDOWS = ["openai-codex:primary", "openai-codex:secondary"];

function resetCountdown(resetsAt: number, now: number): string {
	const minutes = Math.ceil((resetsAt - now) / 60_000);
	if (minutes <= 0) return "reset due";
	if (minutes < 60) return `~${minutes}m`;
	if (minutes < 1_440) return `~${Math.floor(minutes / 60)}h`;
	return `~${Math.floor(minutes / 1_440)}d`;
}

export default function openAIRateLimits(omp: ExtensionAPI): void {
	let timer: NodeJS.Timeout | undefined;
	let active: AbortController | undefined;

	function stop(ctx: ExtensionContext): void {
		clearInterval(timer);
		active?.abort();
		active = undefined;
		if (ctx.mode === "tui") ctx.ui.setStatus(STATUS, undefined);
	}

	function start(ctx: ExtensionContext): void {
		stop(ctx);
		if (ctx.mode !== "tui" || ctx.model?.provider !== PROVIDER || !ctx.modelRegistry.isUsingOAuth(ctx.model)) return;
		const controller = new AbortController();
		active = controller;
		const registry = ctx.modelRegistry;
		const auth = registry.authStorage;
		const sessionId = ctx.sessionManager.getSessionId();
		let fetching = false;

		async function refresh(): Promise<void> {
			if (fetching || controller.signal.aborted) return;
			fetching = true;
			try {
				const reports = await auth.usage.reports({
					provider: PROVIDER,
					background: true,
					baseUrlResolver: provider => registry.getProviderBaseUrl(provider),
					signal: controller.signal,
				});
				if (controller.signal.aborted) return;
				const accounts = auth.oauth.accounts(PROVIDER, sessionId);
				const credential = accounts.length === 1 ? accounts[0] : accounts.find(account => account.active);
				const report = credential && reports?.find(
					({ metadata }) =>
						metadata?.credentialId === credential.credentialId ||
						(Array.isArray(metadata?.credentialIds) && metadata.credentialIds.includes(credential.credentialId)),
				);
				const limits = report?.limits.filter(limit => PLAN_WINDOWS.includes(limit.id)) ?? [];
				limits.sort((a, b) => (a.window?.durationMs ?? Infinity) - (b.window?.durationMs ?? Infinity));
				const windows: string[] = [];
				const now = Date.now();
				for (const limit of limits) {
					const remaining = limit.amount.remainingFraction;
					if (!limit.window || remaining === undefined || !Number.isFinite(remaining)) continue;
					const { id: label, resetsAt } = limit.window;
					const reset = resetsAt === undefined ? "" : ` (${resetCountdown(resetsAt, now)})`;
					windows.push(`${label} ${Math.round(remaining * 100)}% left${reset}`);
				}
				ctx.ui.setStatus(STATUS, windows.length ? `Codex ${windows.join(" | ")}` : undefined);
			} catch {
				if (!controller.signal.aborted) ctx.ui.setStatus(STATUS, undefined);
			} finally {
				fetching = false;
			}
		}

		void refresh();
		timer = setInterval(() => void refresh(), 60_000);
		timer.unref();
	}

	omp.on("session_start", (_event, ctx) => start(ctx));
	omp.on("session_switch", (_event, ctx) => start(ctx));
	omp.on("model_select", (_event, ctx) => start(ctx));
	omp.on("session_shutdown", (_event, ctx) => stop(ctx));
}
