import { expect, test } from "bun:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import extension from "./index.ts";

test("wraps only target renderers and delegates expanded slots", () => {
	let resolve: any;
	extension({ registerToolRenderer: (fn: any) => { resolve = fn; } } as any);
	const call = { render: () => ["original call"], invalidate() {} };
	const output = { render: () => ["original output"], invalidate() {} };
	const original = { renderCall: () => call, renderResult: () => output };
	expect(resolve("read", () => original)).toBe(original);
	expect(resolve("subagent", () => undefined)).toBeUndefined();
	for (const name of ["bash", "codemode", "subagent"]) {
		const renderer = resolve(name, () => original);
		const ctx: any = { state: {}, args: { command: "echo first\necho second", agent: "reviewer" }, expanded: false, isPartial: true, executionStarted: true };
		const summary = renderer.renderCall(ctx.args, {}, ctx);
		expect(summary.render(80)[0]).toContain(`${name} running`);
		const details = name === "codemode" ? { calls: [{ name: "tools.read" }, { name: "tools.bash" }] } : { failed: true };
		ctx.isPartial = false; ctx.durationMs = 1234;
		renderer.renderResult({ content: [], details }, { expanded: false, isPartial: false }, {}, ctx);
		const line = summary.render(80)[0];
		expect(line).toContain(name === "subagent" ? "failed 1.2s" : "done 1.2s");
		if (name === "codemode") expect(line).toContain("2 calls: tools.read, tools.bash");
		if (name === "bash") expect(line).toContain("echo first echo second");
		for (const width of [12, 20, 40]) {
			expect(summary.render(width)).toHaveLength(1);
			expect(visibleWidth(summary.render(width)[0])).toBeLessThanOrEqual(width);
		}
		ctx.expanded = true;
		expect(renderer.renderCall(ctx.args, {}, ctx)).toBe(call);
		expect(renderer.renderResult({ content: [], details }, { expanded: true, isPartial: false }, {}, ctx)).toBe(output);
	}
});

test("uses actual error flags and child failures without inventing time", () => {
	let resolve: any;
	extension({ registerToolRenderer: (fn: any) => { resolve = fn; } } as any);
	const renderer = resolve("subagent", () => ({}));
	const ctx: any = { state: {}, args: { tasks: [{ agent: "worker" }, { agent: "reviewer" }] }, isPartial: true, executionStarted: true };
	const summary = renderer.renderCall(ctx.args, {}, ctx);
	renderer.renderResult({ details: { results: [{ status: "completed", exitCode: 1 }] } }, { isPartial: false }, {}, ctx);
	expect(summary.render(80)[0]).toBe("subagent failed - 2 tasks: worker, reviewer");
	ctx.isError = true;
	renderer.renderResult({ details: {} }, { isPartial: false }, {}, ctx);
	expect(summary.render(80)[0]).toContain("failed");
});
