import { SpotClient as Htx } from "@siebly/htx-api";
import { RestClient as Hyper } from "@siebly/hyperliquid-api";
import { SpotClient as Kraken } from "@siebly/kraken-api";
import { MainClient as Binance } from "binance";
import { RestClientV2 as Bitget } from "bitget-api";
import { RestClientV5 as Bybit } from "bybit-api";
import { CBAdvancedTradeClient as Coinbase } from "coinbase-api";
import { RestClient as Gate } from "gateio-api";
import { SpotClient as Kucoin } from "kucoin-api";
import { RestClient as Okx } from "okx-api";
import {
	analyze,
	type Candle,
	check,
	completed,
	HOUR,
	type Settings,
} from "./math.js";

export const venues = [
	"gateio",
	"kucoin",
	"coinbase",
	"hyperliquid",
	"kraken",
	"htx",
	"binance",
	"bybit",
	"okx",
	"bitget",
] as const;
export type Venue = (typeof venues)[number];
export interface Market {
	venue: Venue;
	asset: string;
}
export type Pair = readonly [Market, Market];
export const network = { timeout: 10000, maxRedirects: 0 };
export function symbolOf({ venue, asset }: Market) {
	check(
		venues.includes(venue) && /^[A-Z0-9]{2,12}$/.test(asset),
		"Invalid venue or asset",
	);
	switch (venue) {
		case "kraken":
			return `${asset === "BTC" ? "XBT" : asset}USD`;
		case "coinbase":
			return `${asset}-USD`;
		case "hyperliquid":
			return asset;
		case "gateio":
			return `${asset}_USDT`;
		case "kucoin":
		case "okx":
			return `${asset}-USDT`;
		case "htx":
			return `${asset.toLowerCase()}usdt`;
		default:
			return `${asset}USDT`;
	}
}
function number(v: unknown) {
	check(
		typeof v === "number" || (typeof v === "string" && /^\d+(\.\d+)?$/.test(v)),
		"Bad market number",
	);
	return Number(v);
}
const candle = (time: unknown, close: unknown, scale = 1) => ({
	time: number(time) * scale,
	close: number(close),
});
async function read(
	m: Market,
	now: number,
	limit: number,
): Promise<[Candle[], unknown]> {
	const symbol = symbolOf(m),
		startTime = Math.floor(now / HOUR) * HOUR - limit * HOUR;
	switch (m.venue) {
		case "gateio": {
			const c = new Gate({}, network),
				currency_pair = symbol;
			const bars = await c.getSpotCandles({
				currency_pair,
				interval: "1h",
				limit,
			});
			return [
				bars
					.filter((b) => String(b[7]) !== "false")
					.map((b) => candle(b[0], b[2], 1000)),
				(await c.getSpotTicker({ currency_pair }))[0].last,
			];
		}
		case "kucoin": {
			const c = new Kucoin({}, network);
			const bars = await c.getKlines({
				symbol,
				type: "1hour",
				startAt: startTime / 1000,
			});
			return [
				bars.data.map((b) => candle(b[0], b[2], 1000)),
				(await c.getTicker({ symbol })).data.price,
			];
		}
		case "coinbase": {
			const c = new Coinbase({}, network),
				product_id = symbol;
			const bars = await c.getPublicProductCandles({
				product_id,
				start: String(startTime / 1000),
				end: String(Math.floor(now / 1000)),
				granularity: "ONE_HOUR",
				limit,
			});
			return [
				bars.candles.map((b) => candle(b.start, b.close, 1000)),
				(await c.getPublicProduct({ product_id })).price,
			];
		}
		case "hyperliquid": {
			const c = new Hyper({}, network);
			const bars = await c.getCandles({
				coin: symbol,
				startTime,
				interval: "1h",
				endTime: now,
			});
			return [
				bars.map((b) => candle(b.t, b.c)),
				(await c.getAllMids())[symbol],
			];
		}
		case "kraken": {
			const c = new Kraken({}, network),
				pair = symbol;
			const data = (
				await c.getCandles({ pair, interval: 60, since: startTime / 1000 })
			).result;
			const bars = Object.values(data).find((v) => Array.isArray(v));
			check(bars, "Missing bars");
			return [
				bars.map((b) => candle(b[0], b[4], 1000)),
				Object.values((await c.getTicker({ pair })).result)[0].c[0],
			];
		}
		case "htx": {
			const c = new Htx({}, network);
			const bars = await c.getKlines({ symbol, period: "60min", size: limit });
			return [
				bars.data.map((b) => candle(b.id, b.close, 1000)),
				(await c.getTicker({ symbol })).tick.close,
			];
		}
		case "binance": {
			const c = new Binance({}, network);
			const bars = await c.getKlines({ symbol, interval: "1h", limit });
			const ticker = await c.getSymbolPriceTicker({ symbol });
			check(!Array.isArray(ticker), "Expected one ticker");
			return [bars.map((b) => candle(b[0], b[4])), ticker.price];
		}
		case "bybit": {
			const c = new Bybit({}, network);
			const bars = await c.getKline({
				category: "spot",
				symbol,
				interval: "60",
				limit,
			});
			return [
				bars.result.list.map((b) => candle(b[0], b[4])),
				(await c.getTickers({ category: "spot", symbol })).result.list[0]
					.lastPrice,
			];
		}
		case "okx": {
			const c = new Okx({}, network),
				instId = symbol;
			const bars = await c.getCandles({
				instId,
				bar: "1H",
				limit: String(limit),
			});
			return [
				bars.filter((b) => String(b[8]) === "1").map((b) => candle(b[0], b[4])),
				(await c.getTicker({ instId }))[0].last,
			];
		}
		case "bitget": {
			const c = new Bitget({}, network);
			const bars = await c.getSpotCandles({
				symbol,
				granularity: "1h",
				limit: String(limit),
			});
			return [
				bars.data.map((b) => candle(b[0], b[4])),
				(await c.getSpotTicker({ symbol })).data[0].lastPr,
			];
		}
	}
}
export async function fetchMarket(
	{ venue, asset }: Market,
	limit = 168,
	now = Date.now(),
) {
	const m = { venue, asset };
	check(
		Number.isInteger(limit) && limit >= 60 && limit <= 299,
		"Limit must be 60–299",
	);
	try {
		const [rows, ticker] = await read(m, now, limit + 1);
		const candles = completed(rows, now).slice(-limit),
			price = number(ticker);
		check(
			candles.length >= 60 && Number.isFinite(price) && price > 0,
			"Missing market data",
		);
		return { ...m, candles, price };
	} catch {
		throw new Error(`${m.venue} public data unavailable or invalid`);
	}
}
export async function scan(
	pairs: Pair[],
	options: Settings & { limit?: number } = {},
) {
	check(
		pairs.length > 0 &&
			pairs.length <= 45 &&
			pairs.every((pair) => pair.length === 2),
		"Choose 1–45 pairs",
	);
	const now = options.now ?? Date.now();
	const markets = new Map(
		pairs.flat().map((m) => [`${m.venue}:${m.asset}`, m]),
	);
	const cache = new Map<string, Awaited<ReturnType<typeof fetchMarket>>>();
	const queue = markets.entries();
	await Promise.all(
		Array.from({ length: 4 }, async () => {
			for (const [key, m] of queue) {
				try {
					cache.set(key, await fetchMarket(m, options.limit, now));
				} catch {
					/* Report missing venues with each affected pair. */
				}
			}
		}),
	);
	const results = [],
		errors = [];
	for (const pair of pairs) {
		const [a, b] = pair.map((m) => `${m.venue}:${m.asset}`);
		const label = `${a},${b}`;
		try {
			const x = cache.get(a),
				y = cache.get(b);
			check(
				x && y,
				`Unavailable: ${[a, b].filter((k) => !cache.has(k)).join(",")}`,
			);
			results.push({
				pair: label,
				...analyze(x.candles, y.candles, { ...options, now }),
			});
		} catch (e) {
			errors.push({
				pair: label,
				error: e instanceof Error ? e.message : "Invalid pair",
			});
		}
	}
	return {
		warning:
			"Multiple comparisons increase false positives. Tests are unadjusted.",
		results: results.sort((a, b) => a.adf - b.adf),
		errors,
	};
}

function step(places: unknown) {
	const n = number(places);
	check(Number.isInteger(n) && n >= 0 && n <= 18, "Invalid precision");
	return (10 ** -n).toFixed(n);
}
function rules(
	tick: unknown,
	lot: unknown,
	minValue: unknown,
	minSize: unknown = 0,
) {
	check(
		[tick, lot, minValue, minSize].every(
			(x) => Number.isFinite(number(x)) && number(x) >= 0,
		) &&
			number(tick) > 0 &&
			number(lot) > 0,
		"Invalid market rules",
	);
	return {
		tick: String(tick),
		lot: String(lot),
		minValue: String(minValue),
		minSize: String(minSize),
	};
}
export async function fetchRules(m: Market, price: number) {
	const symbol = symbolOf(m);
	switch (m.venue) {
		case "gateio": {
			const r = await new Gate({}, network).getSpotCurrencyPair({
				currency_pair: symbol,
			});
			return rules(
				step(r.precision),
				step(r.amount_precision),
				r.min_quote_amount,
				r.min_base_amount,
			);
		}
		case "kucoin": {
			const { data: r } = await new Kucoin({}, network).getSymbol({ symbol });
			return rules(
				r.priceIncrement,
				r.baseIncrement,
				r.minFunds,
				r.baseMinSize,
			);
		}
		case "coinbase": {
			const r = await new Coinbase({}, network).getPublicProduct({
				product_id: symbol,
			});
			return rules(
				r.price_increment || r.quote_increment,
				r.base_increment,
				r.quote_min_size,
				r.base_min_size,
			);
		}
		case "hyperliquid": {
			const r = (await new Hyper({}, network).getPerpMetadata()).universe.find(
				(x) => x.name === symbol,
			);
			check(r, "Unknown perpetual");
			const digits = Math.max(
				0,
				Math.min(6 - r.szDecimals, 4 - Math.floor(Math.log10(price))),
			);
			return rules(step(digits), step(r.szDecimals), 10);
		}
		case "kraken": {
			const r = Object.values(
				(await new Kraken({}, network).getAssetPairs({ pair: symbol })).result,
			)[0];
			return rules(
				r.tick_size ?? step(r.pair_decimals),
				step(r.lot_decimals),
				r.costmin ?? 0,
				r.ordermin,
			);
		}
		case "htx": {
			const r = (
				await new Htx({}, network).getMarketSymbolsSettings({ symbols: symbol })
			).data.find((x) => x.symbol === symbol);
			check(r, "Unknown symbol");
			return rules(step(r.pp), step(r.ap), r.minov);
		}
		case "binance": {
			const filters = (
				await new Binance({}, network).getExchangeInfo({ symbol })
			).symbols[0].filters;
			const lot = filters.find((f) => f.filterType === "LOT_SIZE");
			const min = filters.find(
				(f) => f.filterType === "NOTIONAL" || f.filterType === "MIN_NOTIONAL",
			);
			return rules(
				filters.find((f) => f.filterType === "PRICE_FILTER")?.tickSize,
				lot?.stepSize,
				min?.minNotional,
				lot?.minQty,
			);
		}
		case "bybit": {
			const r = (
				await new Bybit({}, network).getInstrumentsInfo({
					category: "spot",
					symbol,
				})
			).result.list[0];
			return rules(
				r.priceFilter.tickSize,
				r.lotSizeFilter.basePrecision,
				r.lotSizeFilter.minOrderAmt,
				r.lotSizeFilter.minOrderQty,
			);
		}
		case "okx": {
			const [r] = await new Okx({}, network).getInstruments({
				instType: "SPOT",
				instId: symbol,
			});
			return rules(r.tickSz, r.lotSz, 0, r.minSz);
		}
		case "bitget": {
			const [r] = (await new Bitget({}, network).getSpotSymbolInfo({ symbol }))
				.data;
			return rules(
				step(r.pricePrecision),
				step(r.quantityPrecision),
				r.minTradeUSDT,
				r.minTradeAmount,
			);
		}
	}
}
