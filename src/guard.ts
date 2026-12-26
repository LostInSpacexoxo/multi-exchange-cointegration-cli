import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { Decimal } from "decimal.js";
import { credentials } from "./broker.js";
import type { Pair, Venue } from "./markets.js";
import { check, HOUR } from "./math.js";
import { type Options, type Plan, planOrder } from "./plan.js";

export interface Consent {
	live?: boolean;
	confirm?: boolean;
}
export const disclosure =
	"Hyperliquid SDK 1.2.0 sets a referral code and may approve a 0.1% builder fee.";
export const caps = Object.freeze({ order: 100, hour: 250, day: 500, open: 3 });
const D = Decimal.clone({ precision: 60 });
function authorize({ live = false, confirm = false }: Consent) {
	check(
		typeof live === "boolean" && (!live || confirm === true),
		"Live action requires --live and --confirm",
	);
	return live;
}
function journal(live: boolean) {
	const dir = join(homedir(), ".multi-exchange-cointegration-cli");
	const path = join(dir, "orders.sqlite");
	if (live) mkdirSync(dir, { recursive: true, mode: 0o700 });
	const db = new DatabaseSync(live || existsSync(path) ? path : ":memory:");
	db.exec(`PRAGMA busy_timeout=5000;
 PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS orders(
 id TEXT PRIMARY KEY, signal TEXT NOT NULL, owner TEXT NOT NULL, venue TEXT NOT NULL,
 symbol TEXT NOT NULL, leg TEXT NOT NULL, value TEXT NOT NULL, time INTEGER NOT NULL,
 status TEXT NOT NULL, orderId TEXT, proof TEXT, filled TEXT, imbalance TEXT
 ) STRICT;`);
	return db;
}
function transaction<T>(db: DatabaseSync, fn: () => T) {
	db.exec("BEGIN IMMEDIATE");
	try {
		const result = fn();
		db.exec("COMMIT");
		return result;
	} catch (e) {
		db.exec("ROLLBACK");
		throw e;
	}
}

function reserve(db: DatabaseSync, plan: Plan, owners: string[]) {
	const now = Date.now(),
		day = Math.floor(now / (24 * HOUR)) * 24 * HOUR;
	const signal = JSON.stringify([
		plan.lastTime,
		...plan.legs.map((l) => `${l.venue}:${l.symbol}`).sort(),
	]);
	const ids = [randomUUID(), randomUUID()];
	return transaction(db, () => {
		check(
			!db.prepare("SELECT 1 FROM orders WHERE signal=?").get(signal),
			"Already reserved this pair and candle",
		);
		const gross = plan.legs.reduce((s, l) => {
			const n = new D(l.price).mul(l.quantity);
			check(
				n.gt(0) && n.lte(caps.order) && n.eq(l.notional),
				"Order cap or notional mismatch",
			);
			return s.plus(n);
		}, new D(0));
		let hour = gross,
			daily = gross;
		for (const row of db
			.prepare(
				"SELECT value,time FROM orders WHERE time>=? AND status!='skipped'",
			)
			.all(Math.min(day, now - HOUR))) {
			if (Number(row.time) >= now - HOUR) hour = hour.plus(String(row.value));
			if (Number(row.time) >= day) daily = daily.plus(String(row.value));
		}
		const count = db
			.prepare(
				"SELECT count(*) AS n FROM orders WHERE status NOT IN ('filled','cancelled','skipped')",
			)
			.get();
		const open = Number(count?.n) + 2;
		check(hour.lte(caps.hour), "Rolling hour cap");
		check(daily.lte(caps.day), "UTC day cap");
		check(open <= caps.open, "Open or pending order cap");
		if (owners.length) {
			const insert = db.prepare(
				"INSERT INTO orders(id,signal,owner,venue,symbol,leg,value,time,status) VALUES(?,?,?,?,?,?,?,?,'reserved')",
			);
			for (const [i, l] of plan.legs.entries()) {
				insert.run(
					ids[i],
					signal,
					owners[i],
					l.venue,
					l.symbol,
					JSON.stringify(l),
					l.notional,
					now,
				);
			}
		}
		return {
			ids,
			checks: {
				caps,
				projectedHour: hour.toFixed(),
				projectedDay: daily.toFixed(),
				projectedOpen: open,
				minimumsAndIncrements: "passed",
			},
		};
	});
}

export async function execute(pair: Pair, options: Options & Consent = {}) {
	const live = authorize(options);
	const plan = await planOrder(pair, options);
	return dispatch(plan, live);
}

// Internal only. The package entry point exposes execution from fresh market data.
async function dispatch(plan: Plan, live: boolean) {
	const clients = live ? plan.legs.map((l) => credentials(l.venue)) : [];
	const db = journal(live);
	try {
		const { ids, checks } = reserve(
			db,
			plan,
			clients.map((c) => c.owner),
		);
		if (!live) return { dryRun: true, plan, checks };
		const results = [];
		let halt = false;
		for (const [i, leg] of plan.legs.entries()) {
			const id = ids[i];
			let status = "skipped",
				orderId: string | null = null,
				filled: string | null = null;
			const now = Date.now();
			if (!halt && Math.floor(now / HOUR) * HOUR === plan.lastTime + HOUR) {
				db.prepare("UPDATE orders SET status='sending',time=? WHERE id=?").run(
					now,
					id,
				);
				try {
					const receipt = await clients[i].send(leg);
					status = receipt.status;
					orderId = receipt.orderId;
					filled = receipt.filled;
				} catch {
					status = "ambiguous";
				}
			}
			halt = !["open", "filled"].includes(status);
			const proof = orderId ? clients[i].proof(id, leg.symbol, orderId) : null;
			db.prepare(
				"UPDATE orders SET status=?,orderId=?,filled=?,proof=? WHERE id=?",
			).run(status, orderId, filled, proof, id);
			results.push({ id, status, orderId, filled });
		}
		const imbalance = results.every((r) => r.status === "filled")
			? "both filled"
			: results.every((r) => r.status === "open")
				? "fills unconfirmed"
				: "possible unhedged exposure";
		db.prepare("UPDATE orders SET imbalance=? WHERE id IN (?,?)").run(
			imbalance,
			...ids,
		);
		return { dryRun: false, plan, checks, results, imbalance };
	} finally {
		db.close();
	}
}

function owned(row: Record<string, SQLOutputValue>) {
	const venue = row.venue as Venue,
		symbol = String(row.symbol),
		orderId = String(row.orderId);
	const client = credentials(venue);
	check(
		row.owner === client.owner &&
			row.proof === client.proof(String(row.id), symbol, orderId),
		"Credential or order mismatch",
	);
	return { client, venue, symbol, orderId };
}

export async function cancelOwned(id: string, options: Consent = {}) {
	const live = authorize(options);
	const db = journal(live);
	try {
		const { client, orderId, symbol, venue } = transaction(db, () => {
			const row = db
				.prepare(
					"SELECT * FROM orders WHERE id=? AND status IN ('open','partial')",
				)
				.get(id);
			check(row?.orderId && row.imbalance, "No cancellable owned order");
			const target = owned(row);
			if (live)
				db.prepare("UPDATE orders SET status='cancelling' WHERE id=?").run(id);
			return target;
		});
		const target = { id, orderId, venue, symbol };
		if (!live) return { ...target, dryRun: true };
		const accepted = await client.cancel(symbol, orderId).catch(() => false);
		const status = !accepted
			? "cancel-ambiguous"
			: ["gateio", "binance", "hyperliquid", "kraken"].includes(venue)
				? "cancelled"
				: "cancel-pending";
		db.prepare("UPDATE orders SET status=? WHERE id=?").run(status, id);
		return { ...target, dryRun: false, status };
	} finally {
		db.close();
	}
}

export async function statusOwned(id: string, options: Consent = {}) {
	const live = authorize(options);
	const db = journal(live);
	try {
		const row = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
		check(row?.orderId && row.imbalance, "No acknowledged owned order");
		const { client, symbol, orderId } = owned(row);
		if (live) {
			const state = await client.refresh(symbol, orderId).catch(() => {
				throw new Error("Status unavailable, reservation retained");
			});
			const { quantity } = JSON.parse(String(row.leg));
			const amount = new D(state.filled);
			check(
				amount.gte(String(row.filled ?? 0)) && amount.lte(quantity),
				"Invalid cumulative fill",
			);
			const status = amount.eq(quantity)
				? "filled"
				: state.closed
					? "cancelled"
					: row.status === "open" && amount.gt(0)
						? "partial"
						: String(row.status);
			transaction(db, () => {
				const update = db
					.prepare(
						"UPDATE orders SET status=?,filled=? WHERE id=? AND status=? AND filled IS ?",
					)
					.run(status, state.filled, id, String(row.status), row.filled);
				check(update.changes === 1, "Concurrent journal update");
			});
		}
		const orders = db
			.prepare(
				"SELECT id,venue,symbol,status,filled FROM orders WHERE signal=?",
			)
			.all(row.signal);
		const imbalance = orders.every((o) => o.status === "filled")
			? "both filled"
			: "possible unhedged exposure";
		if (live)
			db.prepare("UPDATE orders SET imbalance=? WHERE signal=?").run(
				imbalance,
				row.signal,
			);
		return { dryRun: !live, orders, imbalance };
	} finally {
		db.close();
	}
}
