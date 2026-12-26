export const HOUR = 3600000;
export interface Candle {
	time: number;
	close: number;
}
export interface Settings {
	now?: number;
	lag?: number;
	window?: number;
	holdout?: number;
	entry?: number;
	exit?: number;
	stop?: number;
}
export function check(value: unknown, message: string): asserts value {
	if (!value) throw new Error(message);
}
export function completed(rows: Candle[], now: number) {
	check(
		rows.length <= 5000 && Number.isSafeInteger(now),
		"Invalid time or too many candles",
	);
	const seen = new Set<number>();
	return rows
		.filter(({ time, close }) => {
			check(
				Number.isSafeInteger(time) &&
					time >= 0 &&
					time % HOUR === 0 &&
					!seen.has(time) &&
					Number.isFinite(close) &&
					close > 0,
				"Invalid or duplicate candle",
			);
			seen.add(time);
			return time + HOUR <= now;
		})
		.sort((a, b) => a.time - b.time);
}

function dot(x: number[], y: number[]) {
	return x.reduce((s, v, i) => s + v * y[i], 0);
}
function mean(x: number[]) {
	return x.reduce((s, v) => s + v, 0) / x.length;
}
function varianceSum(x: number[]) {
	const m = mean(x);
	const s = x.reduce((s, v) => s + (v - m) ** 2, 0);
	check(Number.isFinite(s) && s > 1e-18, "Degenerate series");
	return s;
}
function fit(y: number[], x: number[]) {
	const a = mean(x),
		b = mean(y);
	const beta =
		x.reduce((s, v, i) => s + (v - a) * (y[i] - b), 0) / varianceSum(x);
	return { beta, intercept: b - beta * a };
}
export function halfLife(spread: number[]) {
	const { beta: phi } = fit(spread.slice(1), spread.slice(0, -1));
	return phi > 0 && phi < 1 ? -Math.LN2 / Math.log(phi) : null;
}

// Partial out the lagged differences via modified Gram-Schmidt.
// The last column (lagged level) then gives the coefficient and its SE directly.
function residualADF(r: number[], lag: number) {
	const d = r.slice(1).map((v, i) => v - r[i]);
	let y = d.slice(lag),
		x = r.slice(lag, -1);
	const project = (v: number[], q: number[]) => {
		const k = dot(v, q);
		return v.map((z, i) => z - k * q[i]);
	};
	const basis: number[][] = [];
	for (let j = 1; j <= lag; j++) {
		let q = d.slice(lag - j, -j);
		for (const prev of basis) q = project(q, prev);
		const norm = Math.sqrt(dot(q, q));
		check(norm > 1e-10, "Singular ADF");
		q = q.map((v) => v / norm);
		basis.push(q);
		x = project(x, q);
		y = project(y, q);
	}
	const xx = dot(x, x);
	const coefficient = dot(x, y) / xx;
	const rss = y.reduce((s, v, i) => s + (v - coefficient * x[i]) ** 2, 0);
	const stat = coefficient * Math.sqrt((xx * (y.length - lag - 1)) / rss);
	check(xx > 1e-18 && rss > 1e-18 && Number.isFinite(stat), "Degenerate ADF");
	return stat;
}
function score(series: number[], window: number) {
	const w = series.slice(-window);
	return (w[w.length - 1] - mean(w)) / Math.sqrt(varianceSum(w) / (window - 1));
}
export function analyze(
	left: Candle[],
	right: Candle[],
	options: Settings = {},
) {
	const {
		now = Date.now(),
		lag = 1,
		holdout = 0,
		window = 30,
		entry = 2,
		exit = 0.5,
		stop = 4,
	} = options;
	check(
		Number.isInteger(lag) &&
			lag >= 0 &&
			lag <= 12 &&
			Number.isInteger(holdout) &&
			(holdout === 0 || holdout >= 20) &&
			Number.isInteger(window) &&
			window >= 3,
		"Invalid lag, holdout or window",
	);
	check(
		[entry, exit, stop].every(Number.isFinite) &&
			stop > entry &&
			entry > exit &&
			exit >= 0,
		"Invalid thresholds",
	);
	const other = new Map(completed(right, now).map((c) => [c.time, c.close]));
	const aligned = completed(left, now).filter((c) => other.has(c.time));
	const samples = aligned.length - holdout;
	check(samples >= 60 && window < samples, "Insufficient aligned candles");
	check(
		aligned.every((c, i) => !i || c.time - aligned[i - 1].time === HOUR),
		"Gap in hourly data",
	);
	const x = aligned.map((c) => Math.log(Number(other.get(c.time))));
	const y = aligned.map((c) => Math.log(c.close));
	varianceSum(y.slice(0, samples));
	const { beta, intercept } = fit(y.slice(0, samples), x.slice(0, samples));
	const spreads = y.map((v, i) => v - intercept - beta * x[i]);
	const train = spreads.slice(0, samples);
	const test = spreads.slice(samples);
	const adf = residualADF(train, lag);
	// MacKinnon 2010, N=2, constant, 5% response surface.
	const n = samples - 1,
		critical5 = -3.33613 - 6.1101 / n - 6.823 / n ** 2;
	const cointegrated = adf < critical5;
	const life = halfLife(train);
	const validation = holdout
		? {
				samples: holdout,
				meanSpread: mean(test),
				halfLife: halfLife(test),
				rmsRatio: Math.sqrt(
					dot(test, test) / holdout / (varianceSum(train) / samples),
				),
			}
		: null;
	const z = score(spreads, window),
		previousZ = score(spreads.slice(0, -1), window);
	const signal =
		Math.abs(z) >= stop
			? "stop"
			: Math.abs(z) <= exit
				? "exit"
				: cointegrated &&
						life !== null &&
						validation?.halfLife !== null &&
						Math.abs(z) >= entry &&
						Math.sign(z) * previousZ < entry
					? z > 0
						? "short"
						: "long"
					: "hold";
	return {
		samples,
		lastTime: aligned[aligned.length - 1].time,
		beta,
		intercept,
		lag,
		adf,
		critical5,
		cointegrated,
		halfLife: life,
		meanReverting: life !== null,
		spread: spreads[spreads.length - 1],
		z,
		previousZ,
		signal,
		validation,
		method:
			"Approximate Engle-Granger 5% residual test. Statistical estimates only, no guarantees.",
	};
}
