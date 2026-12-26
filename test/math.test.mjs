import assert from "node:assert/strict";
import test from "node:test";
import { analyze, HOUR, halfLife } from "../dist/math.js";

function walks() {
	let seed = 13,
		x = 3,
		y = 4,
		u = 0;
	const noise = () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return (seed / 2 ** 32 - 0.5) * 0.05;
	};
	const rows = Array.from({ length: 1000 }, (_, i) => {
		x += noise();
		y += noise();
		u = 0.8 * u + noise() * 0.3;
		return [Math.exp(0.4 + 1.3 * x + u), Math.exp(x), Math.exp(y)].map(
			(close) => ({ time: i * HOUR, close }),
		);
	});
	return [0, 1, 2].map((j) => rows.map((row) => row[j]));
}
const [a, b, c] = walks();
test("log OLS and augmented residual test distinguish independent walks", () => {
	const fit = analyze(a, b, { lag: 2 });
	// Independent normal-equation solution with pivot elimination.
	assert.ok(Math.abs(fit.adf + 9.71931051390273) < 1e-9);
	assert.ok(Math.abs(fit.halfLife - 2.976242780451721) < 1e-9);
	assert.ok(Math.abs(fit.beta - 1.3) < 0.03);
	assert.ok(Math.abs(fit.intercept - 0.4) < 0.08);
	assert.ok(Math.abs(fit.halfLife - 3.106) < 1);
	assert.equal(fit.cointegrated, true);
	assert.equal(analyze(c, b).cointegrated, false);
	assert.ok(Math.abs(fit.critical5 + 3.34225) < 0.0001);
	assert.equal(halfLife([1, 2, 4, 8]), null);
});
test("chronological split freezes coefficients, excludes unfinished bars", () => {
	const fit = analyze(a, b, { holdout: 100, now: 999 * HOUR });
	assert.equal(fit.beta, analyze(a.slice(0, 899), b).beta);
	assert.equal(fit.validation.samples, 100);
	assert.equal(fit.samples, 899);
});
test("reject invalid, sparse, singular and short inputs", () => {
	for (const data of [
		a.slice(0, 30),
		b,
		a.slice(1).concat(a[1]),
		a.filter((_, i) => i !== 10),
		a.map((r) => ({ ...r, close: 0 })),
	])
		assert.throws(() => analyze(data, b));
	assert.throws(() => analyze(a, b, { lag: -1 }));
});
