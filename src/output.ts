type Row = Record<string, unknown>;
function cells(v: unknown, key = "", out: Row = {}) {
	if (typeof v === "object" && v !== null) {
		for (const [k, item] of Object.entries(v))
			cells(item, key ? `${key}.${k}` : k, out);
	} else out[key] = v;
	return out;
}
function csv(value: unknown) {
	const s = String(value ?? "");
	const prefix =
		typeof value === "string" && /^(?:\s*[=+@\-＝＋＠－]|[\t\r\n])/.test(s)
			? "'"
			: "";
	return `"${prefix}${s.replaceAll('"', '""')}"`;
}
export function render(report: Row, format: string) {
	if (format === "json") return JSON.stringify(report, null, 2);
	const rows =
		Array.isArray(report.results) && Array.isArray(report.errors)
			? [...report.results, ...report.errors].map((item) =>
					cells({ ...item, warning: report.warning }),
				)
			: [cells(report)];
	if (format === "csv") {
		const keys = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
		return [keys, ...rows.map((row) => keys.map((k) => row[k]))]
			.map((row) => row.map(csv).join(","))
			.join("\r\n");
	}
	if (rows.length > 1 && report.warning) {
		const columns = [
			"pair",
			"samples",
			"beta",
			"adf",
			"critical5",
			"cointegrated",
			"halfLife",
			"z",
			"signal",
			"error",
		];
		return [
			String(report.warning),
			"Approximate residual test, statistical estimates only.",
			columns.map((c) => c.padEnd(c === "pair" ? 48 : 14)).join(""),
			...rows.map((row) =>
				columns
					.map((c) => {
						const v = row[c];
						return (
							typeof v === "number" ? String(+v.toFixed(5)) : String(v ?? "-")
						).padEnd(c === "pair" ? 48 : 14);
					})
					.join(""),
			),
		].join("\n");
	}
	return rows
		.map((row) =>
			Object.entries(row)
				.map(([k, v]) => `${k.padEnd(30)}  ${v ?? "n/a"}`)
				.join("\n"),
		)
		.join("\n");
}
