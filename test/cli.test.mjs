import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import * as entry from "multi-exchange-cointegration-cli";
import { render } from "../dist/output.js";

const library = { ...entry };

function cli(...args) {
	return spawnSync(process.execPath, ["dist/cli.js", ...args], {
		encoding: "utf8",
	});
}
test("ESM front door exposes guarded actions only", () => {
	for (const method of [
		"fetchMarket",
		"analyze",
		"scan",
		"execute",
		"planOrder",
		"cancelOwned",
		"statusOwned",
	])
		assert.equal(typeof library[method], "function");
	assert.equal(library.credentials, undefined);
	assert.equal(library.dispatch, undefined);
});
test("help, refusal of CLI credentials and missing consent", () => {
	const help = cli("--help");
	assert.equal(help.status, 0);
	assert.match(help.stdout, /cancel-owned/);
	const denied = cli("execute", "binance:BTC", "okx:BTC", "--live");
	assert.equal(denied.status, 1);
	assert.match(denied.stderr, /0\.1% builder fee/);
	assert.match(denied.stderr, /confirm/);
	const bad = cli("execute", "binance:BTC", "okx:BTC", "--api-key=sentinel");
	assert.equal(bad.status, 1);
	assert.doesNotMatch(bad.stdout + bad.stderr, /sentinel/);
});
test("table and JSON keep details, CSV quotes and neutralizes formulas", () => {
	const report = {
		z: -2,
		nested: { a: " =1+1", b: "@test", c: "-2", d: 'a,"b"\nc' },
	};
	assert.match(render(report, "table"), /nested.a/);
	assert.deepEqual(JSON.parse(render(report, "json")), report);
	assert.ok(
		render(report, "csv").endsWith(`"-2","' =1+1","'@test","'-2","a,""b""\nc"`),
	);
});
