if (process.env.RUN_LIVE_TESTS !== "1") {
	console.error("Set RUN_LIVE_TESTS=1 to enable public network requests");
	process.exit(1);
}
const { fetchMarket, venues } = await import("../dist/markets.js");
await Promise.all(
	venues.map(async (venue) => {
		try {
			const { price, candles } = await fetchMarket({ venue, asset: "BTC" });
			console.log(venue, "PASS", price, candles.length);
		} catch {
			console.error(venue, "FAIL public data unavailable or invalid");
			process.exitCode = 1;
		}
	}),
);
