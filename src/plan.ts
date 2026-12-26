import { Decimal } from "decimal.js";
import {
	fetchMarket,
	fetchRules,
	type Market,
	type Pair,
	symbolOf,
} from "./markets.js";
import { analyze, check, HOUR, type Settings } from "./math.js";

export interface Leg extends Market {
	symbol: string;
	side: "buy" | "sell";
	price: string;
	quantity: string;
	notional: string;
	rules: Awaited<ReturnType<typeof fetchRules>>;
}
export interface Plan {
	legs: [Leg, Leg];
	beta: number;
	z: number;
	lastTime: number;
	hedgeError: string;
}
export type Options = Omit<Settings, "now"> & {
	limit?: number;
	budget?: number;
};
const D = Decimal.clone({ precision: 60 });
export function sizeOrder(
	m: Market,
	last: number,
	side: Leg["side"],
	target: Decimal,
	rules: Leg["rules"],
): Leg {
	const price = new D(last)
		.div(rules.tick)
		.toDecimalPlaces(0, side === "buy" ? D.ROUND_FLOOR : D.ROUND_CEIL)
		.mul(rules.tick);
	const quantity = target.div(price).div(rules.lot).floor().mul(rules.lot);
	const value = quantity.mul(price);
	check(
		price.gt(0) &&
			quantity.gt(0) &&
			quantity.gte(rules.minSize) &&
			value.gte(rules.minValue) &&
			value.gt(0) &&
			value.lte(100),
		"Order outside venue minimums or $100 cap",
	);
	return {
		venue: m.venue,
		asset: m.asset,
		symbol: symbolOf(m),
		side,
		price: price.toFixed(),
		quantity: quantity.toFixed(),
		notional: value.toFixed(),
		rules,
	};
}
export async function planOrder(
	pair: Pair,
	options: Options = {},
): Promise<Plan> {
	check(pair.length === 2, "Expected two markets");
	const now = Date.now(),
		budget = options.budget ?? 100;
	check(
		Number.isFinite(budget) && budget > 0 && budget <= 200,
		"Gross budget must be positive and at most $200",
	);
	const [a, b] = await Promise.all(
		pair.map((m) => fetchMarket(m, options.limit, now)),
	);
	const { beta, signal, z, lastTime } = analyze(a.candles, b.candles, {
		...options,
		now,
	});
	check(lastTime === Math.floor(now / HOUR) * HOUR - HOUR, "Stale data");
	check(
		beta > 0 && (signal === "long" || signal === "short"),
		"No eligible positive-beta entry crossing",
	);
	const [ra, rb] = await Promise.all([
		fetchRules(a, a.price),
		fetchRules(b, b.price),
	]).catch(() => {
		throw new Error("Market rules unavailable");
	});
	const target = new D(budget).div(new D(1).plus(beta));
	const left = sizeOrder(
		a,
		a.price,
		signal === "long" ? "buy" : "sell",
		target,
		ra,
	);
	const right = sizeOrder(
		b,
		b.price,
		signal === "long" ? "sell" : "buy",
		new D(left.notional).mul(beta),
		rb,
	);
	const hedgeError = new D(right.notional).minus(
		new D(left.notional).mul(beta),
	);
	check(
		hedgeError.abs().lte(new D(right.notional).mul(0.05)),
		"Excessive lot rounding mismatch",
	);
	return {
		legs: [left, right],
		lastTime,
		beta,
		z,
		hedgeError: hedgeError.toFixed(),
	};
}
