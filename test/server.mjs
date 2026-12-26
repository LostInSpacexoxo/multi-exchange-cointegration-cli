import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
export const metadata = {
	allPerpMetas: [{ universe: [{ name: "BTC", szDecimals: 5 }] }],
	spotMeta: { tokens: [], universe: [] },
	perpDexs: [null],
	maxBuilderFee: 0,
};
export async function server(t, respond) {
	const app = http.createServer(async (req, res) => {
		let raw = "";
		for await (const chunk of req) raw += chunk;
		const body = raw.startsWith("{")
			? JSON.parse(raw)
			: Object.fromEntries(new URLSearchParams(raw));
		const url = new URL(req.url, "http://localhost");
		const reply = respond({
			body,
			method: req.method,
			headers: req.headers,
			path: url.pathname,
			query: Object.fromEntries(url.searchParams),
		});
		res.writeHead(reply === undefined ? 400 : 200, {
			"content-type": "application/json",
		});
		res.end(JSON.stringify(reply ?? {}));
	});
	app.listen(0, "127.0.0.1");
	await once(app, "listening");
	const { port } = app.address();
	const original = net.Socket.prototype.connect;
	t.mock.method(net.Socket.prototype, "connect", function (...args) {
		const opts = Array.isArray(args[0]) ? args[0][0] : args[0];
		if (opts?.host !== "127.0.0.1" || Number(opts.port) !== port)
			throw Error("Offline test blocked external socket");
		return original.apply(this, args);
	});
	t.mock.method(https, "request", (opts, cb) =>
		http.request(
			{ ...opts, protocol: "http:", hostname: "127.0.0.1", port, agent: false },
			cb,
		),
	);
	syncBuiltinESMExports();
	t.after(() => {
		app.close();
		t.mock.restoreAll();
		syncBuiltinESMExports();
	});
}
