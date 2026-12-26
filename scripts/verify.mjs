import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "cointegration-consumer-"));
const name = "multi-exchange-cointegration-cli";
const run = (bin, args, cwd = dir) =>
	execFileSync(bin, args, {
		cwd,
		env: { ...process.env, npm_config_cache: join(dir, "cache") },
		encoding: "utf8",
		stdio: ["ignore", "pipe", "inherit"],
	});
try {
	const [pack] = JSON.parse(
		run("npm", ["pack", "--json", "--pack-destination", dir], process.cwd()),
	);
	const tarball = join(dir, pack.filename);
	const files = run("tar", ["-tzf", tarball]).trim().split("\n");
	assert.equal(files.length, pack.files.length);
	const privatePaths = [
		homedir(),
		process.cwd(),
		["", "workspace"].join("/"),
		["", "home", "box"].join("/"),
	];
	const patterns = [
		/-----BEGIN [\w ]*PRIVATE KEY-----/,
		/\b(?:gh[pousr]_|github_pat_|npm_|sk-(?:proj-)?|AKIA)[a-zA-Z0-9_-]{16,}/,
		/\b(?:api[_-]?(?:secret|key)|password|passphrase|private[_-]?key|token)["']?\s*[:=]\s*["'][^"'\n]{6,}["']/i,
		/(?:\/Users\/|\/home\/|\/root\/|\/private\/|[A-Za-z]:\\Users\\|\/tmp\/|file:\/\/\/)/,
	];
	for (const path of files) {
		assert.match(
			path,
			/^package\/(?:dist\/[\w.-]+\.(?:js|d\.ts)|LICENSE|README\.md|package\.json)$/,
		);
		const content = `${path}\n${run("tar", ["-xOzf", tarball, path])}`;
		if (
			patterns.some((p) => p.test(content)) ||
			privatePaths.some((p) => p.length > 1 && content.includes(p))
		)
			throw Error(`Potential secret or private path in ${path}`);
	}
	console.log("Scanned", files.length, "packed files");
	writeFileSync(
		join(dir, "package.json"),
		JSON.stringify({ name: "consumer", private: true, type: "module" }),
	);
	run("npm", [
		"install",
		"--ignore-scripts",
		"--no-fund",
		"--no-audit",
		tarball,
		"@types/node@22",
		"typescript@5",
	]);
	const installed = JSON.parse(
		readFileSync(join(dir, "node_modules", name, "package.json"), "utf8"),
	);
	assert.equal(installed.version, "0.1.0");
	assert.equal(installed.scripts.postinstall, undefined);
	const bin = (tool) => join(dir, "node_modules", ".bin", tool);
	assert.match(run(bin(name), ["--help"]), /cancel-owned/);
	run(process.execPath, [
		"--input-type=module",
		"-e",
		`import { analyze, fetchMarket, scan, execute, cancelOwned } from '${name}'; if (![analyze,fetchMarket,scan,execute,cancelOwned].every(f=>typeof f==='function'))process.exit(1)`,
	]);
	writeFileSync(
		join(dir, "consumer.ts"),
		`import { analyze, type Candle, type Pair, scan, execute, statusOwned } from '${name}'
const pair: Pair = [{venue:'kraken',asset:'BTC'}, {venue:'okx',asset:'ETH'}]
export const fit = (a:Candle[],b:Candle[]):number => analyze(a,b,{lag:1}).beta
export const run = async () => [await scan([pair]), (await execute(pair)).plan.legs[0].quantity, await statusOwned('local-id')]
`,
	);
	run(bin("tsc"), [
		"--strict",
		"--noEmit",
		"--module",
		"NodeNext",
		"--target",
		"ES2023",
		"consumer.ts",
	]);
	console.log(
		"Installed CLI, ESM imports and strict TypeScript consumer passed",
	);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
