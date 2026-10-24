#!/usr/bin/env node
// Runs inside `unshare -rn` (a private network namespace where this process is root): puts the public address
// 8.8.8.8 on `lo`, serves the fixture site on it with node:http, and runs the plan's CLI steps against it. Both
// CLIs refuse loopback and private addresses (public-IP guard), so a public address is the only way to reach a
// local fixture without test hooks. Prints one JSON array with the result of every step.
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";

const plan = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
execFileSync("ip", ["link", "set", "lo", "up"]);
execFileSync("ip", ["addr", "add", `${plan.host}/32`, "dev", "lo"]);

let routes = {};
const server = http.createServer((req, res) => {
	const route = routes[req.url.split("#")[0]];
	if (route === undefined) {
		res.writeHead(404, { "Content-Type": "text/plain" }).end("missing");
		return;
	}
	const body = Buffer.from(route.body ?? "");
	res.writeHead(route.status ?? 200, { ...route.headers, "Content-Length": body.length }).end(body);
});
await new Promise((resolve) => server.listen(plan.port, plan.host, resolve));

const results = [];
for (const step of plan.steps) {
	if (step.site !== undefined) routes = plan.sites[step.site];
	if (step.copy !== undefined) fs.cpSync(step.copy[0], step.copy[1], { recursive: true, verbatimSymlinks: true });
	if (step.write !== undefined) fs.writeFileSync(step.write[0], step.write[1]);
	if (step.bin !== undefined) {
		// Async spawn: the fixture server runs on this process's event loop.
		const child = await new Promise((resolve) => {
			const p = spawn(step.bin, ["--json", ...step.args], { stdio: ["pipe", "pipe", "pipe"] });
			let stdout = "";
			let stderr = "";
			p.stdout.on("data", (d) => (stdout += d));
			p.stderr.on("data", (d) => (stderr += d));
			p.stdin.end("");
			p.on("close", (status) => resolve({ status, stdout, stderr }));
		});
		results.push({ step: step.name ?? step.args[0], ...child });
	}
}
server.close();
process.stdout.write(JSON.stringify(results));
