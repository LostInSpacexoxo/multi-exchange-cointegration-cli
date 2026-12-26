#!/usr/bin/env node
import { Command, Option } from "commander";
import {
	analyze,
	cancelOwned,
	disclosure,
	execute,
	fetchMarket,
	type Market,
	type Pair,
	scan,
	statusOwned,
	symbolOf,
	venues,
} from "./index.js";
import { check } from "./math.js";
import { render } from "./output.js";

function market(input: string): Market {
	const [venue, asset, ...extra] = input.split(":");
	check(!extra.length && asset, "Use venue:ASSET");
	const m = { venue, asset } as Market;
	symbolOf(m);
	return m;
}
function parsePair(input: string): Pair {
	const parts = input.split(",");
	check(parts.length === 2, "Use venue:ASSET,venue:ASSET");
	return [market(parts[0]), market(parts[1])];
}
const program = new Command()
	.name("multi-exchange-cointegration-cli")
	.version("0.1.0")
	.description(
		`Hourly Engle-Granger scanner. Dry-run by default.\nMarkets: venue:ASSET (e.g. binance:BTC). Venues: ${venues.join(", ")}\n${disclosure}`,
	)
	.configureOutput({
		writeErr: () => console.error("Invalid command or arguments. See --help."),
	});
function command(name: string, help: string) {
	return program
		.command(name)
		.description(help)
		.addOption(
			new Option("--format <format>", "output")
				.choices(["table", "json", "csv"])
				.default("table"),
		);
}
function settings(c: Command) {
	return c
		.option("--limit <n>", "hourly bars, 60–299", Number, 168)
		.option("--lag <n>", "fixed ADF lag, 0–12", Number, 1)
		.option("--holdout <n>", "reserve final bars (at least 20)", Number, 0)
		.option("--window <n>", "rolling z-score window", Number, 30)
		.option("--entry <n>", "entry crossing", Number, 2)
		.option("--exit <n>", "exit band", Number, 0.5)
		.option("--stop <n>", "stop threshold", Number, 4);
}
function consent(c: Command) {
	return c
		.option("--live", disclosure)
		.option("--confirm", "confirm private action");
}
if (process.argv.includes("--live")) console.error(disclosure);
settings(
	command(
		"scan <pairs...>",
		"Rank up to 45 pairs, each venue:ASSET,venue:ASSET",
	),
).action(async (inputs: string[], opts) => {
	const report = await scan(inputs.map(parsePair), opts);
	console.log(render(report, opts.format));
	if (!report.results.length) process.exitCode = 1;
});
for (const name of ["analyze", "plan-order", "execute"]) {
	const c = settings(
		command(
			`${name} <left> <right>`,
			name === "analyze"
				? "Fit log(left) on log(right)"
				: name === "execute"
					? "Plan or explicitly submit two limits"
					: "Preview two limits on an entry crossing",
		),
	);
	if (name !== "analyze")
		c.option("--budget <usd>", "total gross budget", Number, 100);
	if (name === "execute") consent(c);
	c.action(async (left: string, right: string, opts) => {
		const pair: Pair = [market(left), market(right)];
		if (name === "analyze") {
			const now = Date.now();
			const [a, b] = await Promise.all(
				pair.map((m) => fetchMarket(m, opts.limit, now)),
			);
			console.log(
				render(
					{ left, right, ...analyze(a.candles, b.candles, { ...opts, now }) },
					opts.format,
				),
			);
		} else {
			const report = await execute(pair, opts);
			console.log(render(report, opts.format));
			if (report.imbalance === "possible unhedged exposure")
				process.exitCode = 1;
		}
	});
}
for (const [name, fn] of [
	["cancel-owned", cancelOwned],
	["status-owned", statusOwned],
] as const) {
	consent(
		command(`${name} <id>`, "Use the local journal ID returned by execute"),
	).action(async (id: string, opts) => {
		const report = await fn(id, opts);
		console.log(render(report, opts.format));
		if ("status" in report && report.status === "cancel-ambiguous")
			process.exitCode = 1;
	});
}
program.parseAsync().catch((e) => {
	console.error(e instanceof Error ? e.message : "Request failed");
	process.exitCode = 1;
});
