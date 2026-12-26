import { createHash, createHmac, randomUUID } from "node:crypto";
import { SpotClient as Htx } from "@siebly/htx-api";
import { RestClient as Hyper } from "@siebly/hyperliquid-api";
import { SpotClient as Kraken } from "@siebly/kraken-api";
import { MainClient as Binance } from "binance";
import { RestClientV2 as Bitget } from "bitget-api";
import { RestClientV5 as Bybit } from "bybit-api";
import { CBAdvancedTradeClient as Coinbase } from "coinbase-api";
import { Decimal } from "decimal.js";
import { RestClient as Gate } from "gateio-api";
import { SpotClient as Kucoin } from "kucoin-api";
import { RestClient as Okx } from "okx-api";
import { network, type Venue } from "./markets.js";
import { check } from "./math.js";
import type { Leg } from "./plan.js";

function env(venue: Venue, key: string) {
	const name = `${venue.toUpperCase()}_${key}`;
	const value = process.env[name] ?? "";
	check(value.trim(), `Missing ${name}`);
	return value;
}
export function credentials(venue: Venue) {
	const hyper = venue === "hyperliquid";
	const auth = {
		apiKey: hyper ? "" : env(venue, "API_KEY"),
		apiSecret: hyper ? env(venue, "PRIVATE_KEY") : env(venue, "API_SECRET"),
		apiPass: ["okx", "kucoin", "bitget"].includes(venue)
			? env(venue, "PASSPHRASE")
			: "",
		account: venue === "htx" ? env(venue, "ACCOUNT_ID") : "",
	};
	const owner = createHash("sha256")
		.update(JSON.stringify([venue, auth]))
		.digest("hex");
	return {
		owner,
		// Bind acknowledged orders to the exact market, account and journal entry.
		proof: (id: string, symbol: string, orderId: string) =>
			createHmac("sha256", auth.apiSecret)
				.update(JSON.stringify([owner, id, symbol, orderId]))
				.digest("hex"),
		refresh: (symbol: string, id: string) => lookup(venue, symbol, id, auth),
		send: (leg: Leg) => submit(leg, auth),
		cancel: (symbol: string, id: string) => cancel(venue, symbol, id, auth),
	};
}
interface Auth {
	apiKey: string;
	apiSecret: string;
	apiPass: string;
	account: string;
}
function receipt(orderId: unknown, size: string, filled?: string) {
	check(
		(typeof orderId === "string" || Number.isSafeInteger(orderId)) &&
			/^[a-zA-Z0-9_-]{1,128}$/.test(String(orderId)),
		"Missing order ID",
	);
	const amount = new Decimal(filled ?? 0);
	check(amount.gte(0) && amount.lte(size), "Invalid fill");
	return {
		orderId: String(orderId),
		filled: filled ?? null,
		status: amount.eq(size) ? "filled" : amount.gt(0) ? "partial" : "open",
	};
}
async function submit(
	{ venue, symbol, price, quantity: size, side }: Leg,
	{ apiKey, apiSecret, apiPass, account }: Auth,
) {
	const auth = { apiKey, apiSecret };
	const upper = side === "buy" ? "BUY" : "SELL";
	switch (venue) {
		case "gateio": {
			const r = await new Gate(auth, network).submitSpotOrder({
				currency_pair: symbol,
				side,
				price,
				amount: size,
				type: "limit",
				account: "spot",
			});
			const filled =
				r.filled_amount ??
				(r.left ? new Decimal(size).minus(r.left).toFixed() : undefined);
			check(
				r.status === "open" || r.finish_as === "filled" || Number(filled) > 0,
				"Unconfirmed order",
			);
			return receipt(r.id, size, filled);
		}
		case "kucoin": {
			const r = await new Kucoin(
				{ ...auth, apiPassphrase: apiPass },
				network,
			).submitHFOrder({
				symbol,
				side,
				price,
				size,
				type: "limit",
				clientOid: randomUUID(),
			});
			check(r.code === "200000", "Order not acknowledged");
			return receipt(r.data.orderId, size);
		}
		case "coinbase": {
			const r = await new Coinbase(auth, network).submitOrder({
				product_id: symbol,
				side: upper,
				order_configuration: {
					limit_limit_gtc: {
						base_size: size,
						limit_price: price,
						post_only: false,
					},
				},
			});
			check(r.success, "Order not acknowledged");
			return receipt(r.success_response?.order_id, size);
		}
		case "hyperliquid": {
			const r = await new Hyper(
				{ privateKey: apiSecret },
				network,
			).submitLimitOrder({ symbol, price, size, side });
			check(r.status === "ok", "Order not acknowledged");
			const s = r.response.data.statuses[0];
			check(!("error" in s), "Order rejected");
			return "filled" in s
				? receipt(s.filled.oid, size, s.filled.totalSz)
				: receipt(s.resting.oid, size);
		}
		case "kraken": {
			const r = await new Kraken(auth, network).submitOrder({
				pair: symbol,
				type: side,
				price,
				volume: size,
				ordertype: "limit",
			});
			return receipt(r.result.txid?.[0], size);
		}
		case "htx": {
			const r = await new Htx(auth, network).submitOrder({
				"account-id": account,
				symbol,
				price,
				amount: size,
				type: side === "buy" ? "buy-limit" : "sell-limit",
			});
			check(r.status === "ok", "Order not acknowledged");
			return receipt(r.data, size);
		}
		case "binance": {
			const r = await new Binance(
				{ api_key: apiKey, api_secret: apiSecret },
				network,
			).submitNewOrder({
				symbol,
				side: upper,
				type: "LIMIT",
				timeInForce: "GTC",
				price,
				quantity: size,
				newOrderRespType: "FULL",
			});
			check(
				["NEW", "FILLED", "PARTIALLY_FILLED"].includes(r.status) ||
					Number(r.executedQty) > 0,
				"Order not acknowledged",
			);
			return receipt(r.orderId, size, String(r.executedQty));
		}
		case "bybit": {
			const r = await new Bybit(
				{ key: apiKey, secret: apiSecret },
				network,
			).submitOrder({
				category: "spot",
				symbol,
				side: side === "buy" ? "Buy" : "Sell",
				orderType: "Limit",
				qty: size,
				price,
			});
			check(r.retCode === 0, "Order not acknowledged");
			return receipt(r.result.orderId, size);
		}
		case "okx": {
			const [r] = await new Okx({ ...auth, apiPass }, network).submitOrder({
				instId: symbol,
				side,
				px: price,
				sz: size,
				tdMode: "cash",
				ordType: "limit",
			});
			check(r.sCode === "0", "Order not acknowledged");
			return receipt(r.ordId, size);
		}
		case "bitget": {
			const r = await new Bitget({ ...auth, apiPass }, network).spotSubmitOrder(
				{ symbol, side, price, size, orderType: "limit", force: "gtc" },
			);
			check(r.code === "00000", "Order not acknowledged");
			return receipt(r.data.orderId, size);
		}
	}
}

async function cancel(
	venue: Venue,
	symbol: string,
	id: string,
	{ apiKey, apiSecret, apiPass }: Auth,
) {
	const auth = { apiKey, apiSecret };
	switch (venue) {
		case "gateio": {
			const r = await new Gate(auth, network).cancelSpotOrder({
				currency_pair: symbol,
				order_id: id,
			});
			return r.id === id && r.status === "cancelled";
		}
		case "kucoin": {
			const r = await new Kucoin(
				{ ...auth, apiPassphrase: apiPass },
				network,
			).cancelHFOrder({ orderId: id, symbol });
			return r.code === "200000" && r.data.orderId === id;
		}
		case "coinbase": {
			const [r] = (
				await new Coinbase(auth, network).cancelOrders({ order_ids: [id] })
			).results;
			return r.success && r.order_id === id;
		}
		case "hyperliquid": {
			check(Number.isSafeInteger(Number(id)), "Invalid ID");
			const r = await new Hyper(
				{ privateKey: apiSecret },
				network,
			).cancelOrders({ cancels: [{ a: symbol, o: Number(id) }] });
			return r.status === "ok" && r.response.data.statuses[0] === "success";
		}
		case "kraken": {
			const r = await new Kraken(auth, network).cancelOrder({ txid: id });
			return r.result.count === 1 && !r.result.pending;
		}
		case "htx": {
			const r = await new Htx(auth, network).cancelOrderById({
				orderId: id,
				symbol,
			});
			return r.status === "ok" && r.data === id;
		}
		case "binance": {
			const r = await new Binance(
				{ api_key: apiKey, api_secret: apiSecret },
				network,
			).cancelOrder({ symbol, orderId: id });
			return String(r.orderId) === id && r.status === "CANCELED";
		}
		case "bybit": {
			const r = await new Bybit(
				{ key: apiKey, secret: apiSecret },
				network,
			).cancelOrder({ category: "spot", symbol, orderId: id });
			return r.retCode === 0 && r.result.orderId === id;
		}
		case "okx": {
			const [r] = await new Okx({ ...auth, apiPass }, network).cancelOrder({
				instId: symbol,
				ordId: id,
			});
			return r.sCode === "0" && r.ordId === id;
		}
		case "bitget": {
			const r = await new Bitget({ ...auth, apiPass }, network).spotCancelOrder(
				{ symbol, orderId: id },
			);
			return r.code === "00000" && r.data.orderId === id;
		}
	}
}

async function lookup(
	venue: Venue,
	symbol: string,
	id: string,
	{ apiKey, apiSecret, apiPass }: Auth,
) {
	const auth = { apiKey, apiSecret };
	function snapshot(orderId: unknown, quantity: unknown, closed: boolean) {
		check(String(orderId) === id && quantity != null, "Order mismatch");
		return { filled: new Decimal(String(quantity)).toFixed(), closed };
	}
	switch (venue) {
		case "gateio": {
			const r = await new Gate(auth, network).getSpotOrder({
				order_id: id,
				currency_pair: symbol,
			});
			return snapshot(
				r.id,
				r.filled_amount,
				r.status === "closed" || r.status === "cancelled",
			);
		}
		case "kucoin": {
			const { data: r } = await new Kucoin(
				{ ...auth, apiPassphrase: apiPass },
				network,
			).getHFOrderDetailsByOrderId({ orderId: id, symbol });
			return snapshot(r.id, r.dealSize, r.active === false);
		}
		case "coinbase": {
			const { order: r } = await new Coinbase(auth, network).getOrder({
				order_id: id,
			});
			return snapshot(
				r.order_id,
				r.filled_size,
				["FILLED", "CANCELLED", "EXPIRED", "FAILED"].includes(r.status),
			);
		}
		case "hyperliquid": {
			const r = await new Hyper(
				{ privateKey: apiSecret },
				network,
			).getOrderStatus({ oid: id });
			check(r.status === "order", "Unknown order");
			const o = r.order.order;
			return snapshot(
				o.oid,
				new Decimal(o.origSz).minus(o.sz),
				["filled", "canceled"].includes(r.order.status),
			);
		}
		case "kraken": {
			const r = (await new Kraken(auth, network).getOrders({ txid: id }))
				.result[id];
			return snapshot(
				id,
				r.vol_exec,
				["closed", "canceled", "expired"].includes(r.status),
			);
		}
		case "htx": {
			const r = (await new Htx(auth, network).getOrder({ orderId: id })).data;
			return snapshot(
				r.id,
				r["field-amount"],
				["filled", "partial-canceled", "canceled"].includes(r.state),
			);
		}
		case "binance": {
			const r = await new Binance(
				{ api_key: apiKey, api_secret: apiSecret },
				network,
			).getOrder({ symbol, orderId: id });
			return snapshot(
				r.orderId,
				r.executedQty,
				["FILLED", "EXPIRED", "CANCELED", "REJECTED"].includes(r.status),
			);
		}
		case "bybit": {
			const r = (
				await new Bybit(
					{ key: apiKey, secret: apiSecret },
					network,
				).getHistoricOrders({ category: "spot", symbol, orderId: id })
			).result.list[0];
			return snapshot(
				r.orderId,
				r.cumExecQty,
				["Filled", "Cancelled", "PartiallyFilledCanceled", "Rejected"].includes(
					r.orderStatus,
				),
			);
		}
		case "okx": {
			const [r] = await new Okx({ ...auth, apiPass }, network).getOrderDetails({
				instId: symbol,
				ordId: id,
			});
			return snapshot(
				r.ordId,
				r.accFillSz,
				["filled", "canceled"].includes(r.state),
			);
		}
		case "bitget": {
			const [r] = (
				await new Bitget({ ...auth, apiPass }, network).getSpotOrder({
					orderId: id,
				})
			).data;
			return snapshot(
				r.orderId,
				r.baseVolume,
				["filled", "cancelled"].includes(r.status),
			);
		}
	}
}
