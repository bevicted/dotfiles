import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container, truncateToWidth } from "@earendil-works/pi-tui";

function clean(value: unknown): string {
	return typeof value === "string" ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").replace(/\s+/g, " ").trim() : "";
}

function activity(name: string, args: any, details: any): string {
	if (name === "bash") return clean(args?.command);
	if (name === "subagent") {
		const items = args?.tasks ?? args?.chain;
		if (Array.isArray(items)) {
			const roles = items.map((item) => clean(item?.agent)).filter(Boolean);
			return `${items.length} ${args?.tasks ? "tasks" : "steps"}${roles.length ? `: ${roles.join(", ")}` : ""}`;
		}
		return clean(args?.agent);
	}
	const calls = Array.isArray(details?.calls) ? details.calls : [];
	const names = [...new Set(calls.map((call: any) => clean(call?.name)).filter(Boolean))];
	return calls.length ? `${calls.length} calls${names.length ? `: ${names.join(", ")}` : ""}` : "";
}

function childFailed(details: any): boolean {
	return details?.failed === true || (Array.isArray(details?.results) && details.results.some((item: any) =>
		item.status === "failed" || (item.status !== "running" && item.status !== "queued" &&
			(Boolean(item.failureMessage) || (typeof item.exitCode === "number" && item.exitCode !== 0) || ["error", "aborted", "length"].includes(item.stopReason)))
	));
}

class Summary {
	text = "";
	render(width: number): string[] { return [truncateToWidth(this.text, Math.max(0, width))]; }
	invalidate(): void {}
}

export default function (pi: ExtensionAPI) {
	pi.registerToolRenderer((name, next) => {
		const original = next();
		if (!["bash", "codemode", "subagent"].includes(name) || !original) return original;
		return {
			...original,
			renderCall(args, theme, context) {
				const state = context.state as any;
				if (context.expanded) {
					const component = original.renderCall?.(args, theme, { ...context, lastComponent: state.originalCall }) ?? new Container();
					state.originalCall = component;
					return component;
				}
				const summary = new Summary();
				state.summary = summary;
				const status = context.isPartial ? (context.executionStarted ? "running" : "pending") : context.isError ? "failed" : "done";
				const duration = context.durationMs === undefined ? "" : ` ${context.durationMs < 1000 ? `${Math.round(context.durationMs)}ms` : `${(context.durationMs / 1000).toFixed(1)}s`}`;
				summary.text = `${name} ${status}${duration}${activity(name, args, undefined) ? ` - ${activity(name, args, undefined)}` : ""}`;
				return summary;
			},
			renderResult(result, options, theme, context) {
				const state = context.state as any;
				if (context.expanded) {
					const component = original.renderResult?.(result, options, theme, { ...context, lastComponent: state.originalResult }) ?? new Container();
					state.originalResult = component;
					return component;
				}
				const status = options.isPartial ? "running" : context.isError || (name === "subagent" && childFailed(result.details)) ? "failed" : "done";
				const duration = context.durationMs === undefined ? "" : ` ${context.durationMs < 1000 ? `${Math.round(context.durationMs)}ms` : `${(context.durationMs / 1000).toFixed(1)}s`}`;
				const description = activity(name, context.args, result.details);
				if (state.summary) state.summary.text = `${name} ${status}${duration}${description ? ` - ${description}` : ""}`;
				return new Container();
			},
		};
	});
}
