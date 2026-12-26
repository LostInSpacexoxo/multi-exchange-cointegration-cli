import assert from "node:assert/strict";
import test from "node:test";
import { fetchMarket, scan, venues } from "../dist/markets.js";
import { HOUR } from "../dist/math.js";
import { metadata, server } from "./server.mjs";

const now = 1000 * HOUR;
const rows = (fn) =>
	Array.from({ length: 62 }, (_, i) => fn(now - i * HOUR, String(100 + i)));
const bars = rows((t, c) => [String(t), "1", "2", "3", c, "0", "0", "0", "1"]);
const ok = (data) => ({ code: "0", msg: "", data });
const ku = (data) => ({ code: "200000", data });
const htx = {
	status: "ok",
	data: rows((t, c) => ({ id: t / 1000, close: +c })),
	tick: { close: 99 },
};
const by = (list) => ({ retCode: 0, result: { list } });
const bg = (data) => ({ code: "00000", data });
const replies = {
	gateio: [
		rows((t, c) => [String(t / 1000), "0", c, "0", "0", "0", "0", true]),
		[{ last: "99" }],
	],
	kucoin: [ku(rows((t, c) => [String(t / 1000), "0", c])), ku({ price: "99" })],
	coinbase: [
		{ candles: rows((t, c) => ({ start: String(t / 1000), close: c })) },
		{ price: "99" },
	],
	hyperliquid: [rows((t, c) => ({ t, c })), { BTC: "99" }],
	kraken: [
		{
			error: [],
			result: {
				last: 1,
				XXBTZUSD: rows((t, c) => [t / 1000, "0", "0", "0", c]),
			},
		},
		{ error: [], result: { XXBTZUSD: { c: ["99"] } } },
	],
	htx: [htx, htx],
	binance: [bars, { price: "99" }],
	bybit: [by(bars), by([{ lastPrice: "99" }])],
	okx: [ok(bars), ok([{ last: "99" }])],
	bitget: [bg(bars), bg([{ lastPr: "99" }])],
};
test("keyless SDK candles and tickers on loopback", async (t) => {
	let queue;
	await server(t, ({ body, path, headers }) => {
		assert.equal(headers.authorization, undefined);
		return (
			metadata[body.type] ??
			(/candle|ohlc|kline/i.test(body.type ?? path) ? queue[0] : queue[1])
		);
	});
	for (const venue of venues) {
		queue = replies[venue];
		const result = await fetchMarket({ venue, asset: "BTC" }, 60, now);
		assert.equal(result.price, 99);
		assert.deepEqual(result.candles.at(-1), { time: now - HOUR, close: 101 });
		assert.equal(result.candles.length, 60);
	}
});
test("bounded scan isolates errors and ranks surviving pairs", async (t) => {
	const m = (asset) => ({ venue: "binance", asset });
	await server(t, ({ path, query }) => {
		if (query.symbol === "BADUSDT") return undefined;
		const k = ["BTCUSDT", "ETHUSDT", "LTCUSDT"].indexOf(query.symbol);
		return path.includes("klines")
			? bars.map((r, i) => [
					...r.slice(0, 4),
					+r[4] + Math.sin((k + 1) * i * i),
				])
			: { price: "99" };
	});
	const report = await scan(
		["ETH", "BAD", "LTC"].map((x) => [m("BTC"), m(x)]),
		{ now },
	);
	assert.equal(report.errors.length, 1);
	assert.ok(report.results[0].adf <= report.results[1].adf);
	await assert.rejects(scan(Array(46).fill([m("BTC"), m("ETH")])));
});
