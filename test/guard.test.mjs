import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Decimal } from "decimal.js";
import { cancelOwned, execute, HOUR, statusOwned } from "../dist/index.js";
import { sizeOrder } from "../dist/plan.js";
import { server } from "./server.mjs";

const market = (asset) => ({ venue: "binance", asset });
const pair = (asset = "BTC") => [market(asset), market("ETH")];
const consent = { live: true, confirm: true };
const options = { ...consent, budget: 90 };
async function fixture(t, states = []) {
	const dir = mkdtempSync(join(tmpdir(), "pairs-"));
	const previous = process.env.HOME;
	process.env.HOME = dir;
	process.env.BINANCE_API_KEY = "fixture";
	process.env.BINANCE_API_SECRET = "fixture";
	t.after(() => {
		process.env.HOME = previous;
		rmSync(dir, { recursive: true, force: true });
	});
	const privateCalls = [];
	let now = Date.UTC(2026, 1, 1, 8, 15);
	t.mock.method(Date, "now", () => now);
	const read = () => {
		const db = new DatabaseSync(
			join(dir, ".multi-exchange-cointegration-cli", "orders.sqlite"),
			{ readOnly: true },
		);
		const records = db.prepare("SELECT * FROM orders").all();
		db.close();
		return records;
	};
	await server(t, ({ method, path, query, body }) => {
		if (path.endsWith("klines"))
			return Array.from({ length: 168 }, (_, i) => {
				const offset =
					query.symbol === "ETHUSDT"
						? 0
						: 0.002 *
							(Math.sin(i * i) +
								0.6 * Math.sin((i - 1) ** 2) +
								(i === 167 ? 4 : 0));
				return [
					(Math.floor(now / HOUR) - 168 + i) * HOUR,
					0,
					0,
					0,
					Math.exp(4 + 0.001 * i + offset),
				];
			});
		if (path.endsWith("ticker/price")) return { price: "64.025" };
		if (path.endsWith("exchangeInfo"))
			return {
				symbols: [
					{
						filters: [
							{ filterType: "LOT_SIZE", minQty: "0.01", stepSize: "0.01" },
							{ filterType: "PRICE_FILTER", tickSize: "0.05" },
							{ filterType: "NOTIONAL", minNotional: "5" },
						],
					},
				],
			};
		const p = { ...body, ...query };
		privateCalls.push({ method, count: read().length });
		if (method === "DELETE") return { orderId: p.orderId, status: "CANCELED" };
		if (method === "GET")
			return {
				orderId: p.orderId,
				status: "PARTIALLY_FILLED",
				executedQty: ".2",
			};
		const status = states.shift() ?? "NEW";
		if (status === "TIMEOUT") return undefined;
		return {
			orderId: privateCalls.length,
			status,
			executedQty:
				status === "FILLED"
					? p.quantity
					: status === "PARTIALLY_FILLED"
						? ".1"
						: "0",
		};
	});
	return {
		privateCalls,
		path: join(dir, ".multi-exchange-cointegration-cli", "orders.sqlite"),
		read,
		advance: (hours) => {
			now += hours * HOUR;
		},
	};
}
test("dry preview is exact, private gates and caps fail closed", async (t) => {
	const { privateCalls } = await fixture(t);
	delete process.env.BINANCE_API_SECRET;
	const preview = await execute(pair());
	assert.equal(preview.dryRun, true);
	assert.deepEqual(
		preview.plan.legs.map((l) => [l.side, l.price, l.quantity, l.notional]),
		[
			["sell", "64.05", "0.77", "49.3185"],
			["buy", "64", "0.77", "49.28"],
		],
	);
	assert.equal(preview.checks.projectedHour, "98.5985");
	await assert.rejects(execute(pair(), { live: true }), /confirm/);
	await assert.rejects(execute(pair(), consent), /Missing/);
	await assert.rejects(execute(pair(), { budget: 1 }), /minimums/);
	assert.equal(privateCalls.length, 0);
	assert.throws(
		() =>
			sizeOrder(market("BTC"), 100, "buy", new Decimal(101), {
				tick: "1",
				lot: ".01",
				minSize: 0,
				minValue: 0,
			}),
		/cap/,
	);
});
test("atomic reservation, owned cancellation and fill refresh", async (t) => {
	const { privateCalls, read } = await fixture(t);
	const { results } = await execute(pair(), options);
	const id = results[0].id;
	assert.deepEqual(
		privateCalls.map((x) => x.count),
		[2, 2],
	);
	assert.ok(!JSON.stringify(read()).includes("fixture"));
	await assert.rejects(execute(pair(), options), /Already/);
	await assert.rejects(execute(pair("LTC"), options), /pending/);
	await assert.rejects(cancelOwned("1", consent), /owned/);
	process.env.BINANCE_API_SECRET = "different";
	await assert.rejects(cancelOwned(id, consent), /mismatch/);
	process.env.BINANCE_API_SECRET = "fixture";
	assert.equal((await cancelOwned(id)).dryRun, true);
	assert.equal(privateCalls.length, 2);
	const refreshed = await statusOwned(id, consent);
	assert.equal(refreshed.orders.find((r) => r.id === id).status, "partial");
	assert.equal((await cancelOwned(id, consent)).status, "cancelled");
	await assert.rejects(cancelOwned(id, consent), /owned/);
	assert.deepEqual(
		privateCalls.map((x) => x.method),
		["POST", "POST", "GET", "DELETE"],
	);
});
test("partial first leg halts second, ambiguous second retains reservation, no retries", async (t) => {
	const { privateCalls, read } = await fixture(t, [
		"PARTIALLY_FILLED",
		"FILLED",
		"TIMEOUT",
	]);
	const first = await execute(pair(), options);
	assert.deepEqual(
		first.results.map((r) => r.status),
		["partial", "skipped"],
	);
	assert.equal(first.results[0].filled, ".1");
	const second = await execute(pair("LTC"), options);
	assert.deepEqual(
		second.results.map((r) => r.status),
		["filled", "ambiguous"],
	);
	assert.equal(read()[3].imbalance, "possible unhedged exposure");
	await assert.rejects(execute(pair("LTC"), options), /Already/);
	assert.equal(privateCalls.length, 3);
});
test("hour and UTC day notional include fills across journal reopens", async (t) => {
	const { advance, privateCalls } = await fixture(t, Array(12).fill("FILLED"));
	for (const asset of ["BTC", "LTC"]) await execute(pair(asset), options);
	await assert.rejects(execute(pair("SOL"), options), /hour/);
	advance(2);
	for (const asset of ["BTC", "LTC"]) await execute(pair(asset), options);
	advance(2);
	await execute(pair(), options);
	await assert.rejects(execute(pair("SOL"), options), /day/);
	advance(12);
	await execute(pair(), options);
	assert.equal(privateCalls.length, 12);
});
test("edited ownership target fails before any cancellation", async (t) => {
	const { path, privateCalls } = await fixture(t);
	const { results } = await execute(pair(), options);
	const db = new DatabaseSync(path);
	db.prepare("UPDATE orders SET orderId='999' WHERE id=?").run(results[0].id);
	db.close();
	await assert.rejects(cancelOwned(results[0].id, consent), /mismatch/);
	assert.equal(privateCalls.length, 2);
});
test("concurrent submissions cannot both take the last two slots", async (t) => {
	const { privateCalls } = await fixture(t);
	const attempts = await Promise.allSettled([
		execute(pair(), options),
		execute(pair("SOL"), options),
	]);
	assert.equal(attempts.filter((a) => a.status === "fulfilled").length, 1);
	assert.equal(privateCalls.length, 2);
});
