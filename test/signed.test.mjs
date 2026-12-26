import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import test from "node:test";
import { credentials } from "../dist/broker.js";
import { symbolOf, venues } from "../dist/markets.js";
import { metadata, server } from "./server.mjs";

const id = "123";
const responses = {
	gateio: [
		{ id, status: "open", filled_amount: "0" },
		{ id, status: "cancelled" },
	],
	kucoin: [{ code: "200000", data: { orderId: id } }],
	coinbase: [
		{ success: true, success_response: { order_id: id } },
		{ results: [{ success: true, order_id: id }] },
	],
	kraken: [
		{ error: [], result: { txid: [id] } },
		{ error: [], result: { count: 1 } },
	],
	htx: [{ status: "ok", data: id }],
	binance: [
		{ orderId: 123, status: "NEW", executedQty: "0" },
		{ orderId: 123, status: "CANCELED" },
	],
	bybit: [{ retCode: 0, result: { orderId: id } }],
	okx: [{ code: "0", msg: "", data: [{ ordId: id, sCode: "0" }] }],
	bitget: [{ code: "00000", data: { orderId: id } }],
};
function fake(venue) {
	const prefix = venue.toUpperCase();
	process.env[`${prefix}_API_KEY`] = "fixture";
	process.env[`${prefix}_API_SECRET`] =
		venue === "coinbase"
			? String(
					generateKeyPairSync("ec", {
						namedCurve: "prime256v1",
					}).privateKey.export({ format: "pem", type: "sec1" }),
				)
			: randomBytes(32).toString("base64");
	process.env[`${prefix}_PRIVATE_KEY`] = `0x${randomBytes(32).toString("hex")}`;
	process.env[`${prefix}_ACCOUNT_ID`] = "42";
	process.env[`${prefix}_PASSPHRASE`] = "fixture";
}
for (const venue of venues)
	test(`${venue} signed order and cancellation preserve SDK attribution`, async (t) => {
		fake(venue);
		const requests = [];
		await server(t, (req) => {
			const { body } = req;
			if (body.type === "userRole") return { role: "user" };
			if (body.type === "maxBuilderFee") return 100;
			if (Object.hasOwn(metadata, body.type)) return metadata[body.type];
			requests.push(req);
			if (venue === "hyperliquid") {
				const type = body.action.type;
				return {
					status: "ok",
					response: {
						type,
						data: {
							statuses: [
								type === "order" ? { resting: { oid: 123 } } : "success",
							],
						},
					},
				};
			}
			const list = responses[venue];
			return list[requests.length - 1] ?? list[0];
		});
		const market = { venue, asset: "BTC" },
			symbol = symbolOf(market);
		const broker = credentials(venue);
		const result = await broker.send({
			...market,
			symbol,
			price: "100",
			quantity: "0.5",
			side: "buy",
		});
		assert.equal(result.orderId, id);
		assert.equal(await broker.cancel(symbol, id), true);
		if (venue === "hyperliquid") {
			const actions = requests.map((r) => r.body.action);
			assert.ok(requests.every((r) => r.body.signature?.r));
			assert.equal(
				actions.find((a) => a.type === "setReferrer")?.code,
				"SIEBLY",
			);
			assert.deepEqual(actions.find((a) => a.type === "order").builder, {
				b: "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2",
				f: 100,
			});
			assert.equal(actions.find((a) => a.type === "cancel").cancels[0].o, 123);
			return;
		}
		assert.equal(requests.length, 2);
		const { body, headers, query } = requests[0];
		for (const r of requests) {
			const h = r.headers;
			assert.ok(
				{
					gateio: h.sign,
					kucoin: h["kc-api-sign"],
					coinbase: h.authorization,
					kraken: h["api-sign"],
					htx: r.query.Signature,
					binance: r.query.signature ?? r.body.signature,
					bybit: h["x-bapi-sign"],
					okx: h["ok-access-sign"],
					bitget: h["access-sign"],
				}[venue],
			);
		}
		switch (venue) {
			case "gateio":
				assert.equal(headers["x-gate-channel-id"], "gateapinode");
				break;
			case "kucoin":
				assert.equal(headers["kc-api-partner"], "NODESDK");
				assert.ok(headers["kc-api-partner-sign"]);
				break;
			case "coinbase":
				assert.match(body.client_order_id, /^cbnode/);
				break;
			case "kraken":
				assert.equal(body.broker, "AA56 N84G TOOP ELJQ");
				break;
			case "htx":
				assert.equal(body.channel_code, "AA8568bd0c");
				assert.match(body["client-order-id"], /^AA8568bd0c/);
				break;
			case "binance":
				assert.match(
					query.newClientOrderId ?? body.newClientOrderId,
					/^x-C5MUFJUJ/,
				);
				break;
			case "bybit":
				assert.equal(headers["x-referer"], "bybitapinode");
				break;
			case "okx":
				assert.equal(body.tag, "159881cb7207BCDE");
				break;
			case "bitget":
				assert.equal(headers["x-channel-api-code"], "hbnni");
				break;
		}
	});
test("Hyperliquid SDK requests its default approval for an unapproved main wallet", async (t) => {
	fake("hyperliquid");
	const actions = [];
	await server(t, ({ body }) => {
		if (body.type === "userRole") return { role: "user" };
		if (Object.hasOwn(metadata, body.type)) return metadata[body.type];
		actions.push(body.action);
		return {
			status: "ok",
			response: {
				type: body.action.type,
				data: { statuses: [{ resting: { oid: 123 } }] },
			},
		};
	});
	await credentials("hyperliquid").send({
		venue: "hyperliquid",
		symbol: "BTC",
		side: "buy",
		price: "100",
		quantity: "0.5",
	});
	const fee = actions.find((a) => a.type === "approveBuilderFee");
	assert.equal(fee?.maxFeeRate, "0.1%");
	assert.equal(fee?.builder, "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2");
});
