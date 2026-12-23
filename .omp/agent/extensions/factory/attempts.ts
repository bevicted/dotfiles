type Attempt = {
	tree: string;
	tip: string;
	role: string;
	approval?: string;
	integration?: boolean;
	attempt?: number;
	integrationAttempt?: number;
	state: string;
	verdict?: string;
};

type Gate = { tree: string; tip: string } & ({ integration: true } | { approval: string });

const validOrder = (order: number | undefined): order is number =>
	Number.isSafeInteger(order) && order! > 0;

export function nextAttempt(records: Attempt[]): number {
	let max = 0;
	for (const record of records) {
		for (const order of [record.attempt, record.integrationAttempt]) {
			if (order === undefined) continue;
			if (!validOrder(order)) throw new Error("Invalid Factory attempt order.");
			max = Math.max(max, order);
		}
	}
	if (max === Number.MAX_SAFE_INTEGER) throw new Error("Factory attempt order exhausted.");
	return max + 1;
}

export function latestAttemptPassed(records: Attempt[], gate: Gate): boolean {
	const matching = records.filter(record => record.tree === gate.tree && record.tip === gate.tip &&
		("integration" in gate ? record.integration : record.role === "adversarial-reviewer" && record.approval === gate.approval));
	const ordered = matching.filter(record => record.attempt !== undefined);
	// New reservations follow every pre-existing record. Legacy review records have no ordering;
	// legacy integration records are usable only when every matching record has an order.
	const candidates = ordered.length ? ordered : "integration" in gate ? matching : [];
	const orders = new Set<number>();
	let latest: Attempt | undefined;
	let max = 0;
	for (const record of candidates) {
		const order = ordered.length ? record.attempt : record.integrationAttempt;
		if (!validOrder(order) || orders.has(order)) return false;
		orders.add(order);
		if (order > max) { max = order; latest = record; }
	}
	return latest?.state === "completed" && latest.verdict === "pass";
}
