import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";

const cliPath = fileURLToPath(new URL("../src/js/pngpack.cli.js", import.meta.url));

test("CLI works through a symlinked entrypoint", () => {
	const dir = mkdtempSync(join(tmpdir(), "pngpack-cli-"));
	try {
		const link = join(dir, "pngpack");
		const input = join(dir, "input.json");
		const png = join(dir, "out.png");
		const output = join(dir, "decoded.json");

		symlinkSync(cliPath, link);
		writeFileSync(input, JSON.stringify({ hello: "world", count: 3 }));

		const encoded = Bun.spawnSync({
			cmd: [link, "encode", "--codec", "json", input, png],
			stdout: "pipe",
			stderr: "pipe",
		});
		assert.equal(encoded.exitCode, 0, new TextDecoder().decode(encoded.stderr));

		const decoded = Bun.spawnSync({
			cmd: [link, "decode", png, output],
			stdout: "pipe",
			stderr: "pipe",
		});
		assert.equal(decoded.exitCode, 0, new TextDecoder().decode(decoded.stderr));

		assert.deepEqual(JSON.parse(readFileSync(output, "utf8")), { hello: "world", count: 3 });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("CLI auto-detects JSON file input for encode", () => {
	const dir = mkdtempSync(join(tmpdir(), "pngpack-cli-json-"));
	try {
		const link = join(dir, "pngpack");
		const input = join(dir, "payload.json");
		const png = join(dir, "out.png");

		symlinkSync(cliPath, link);
		writeFileSync(input, JSON.stringify({ hello: "json" }));

		const encoded = Bun.spawnSync({
			cmd: [link, "encode", input, png],
			stdout: "pipe",
			stderr: "pipe",
		});
		assert.equal(encoded.exitCode, 0, new TextDecoder().decode(encoded.stderr));

		const decoded = Bun.spawnSync({
			cmd: [link, "decode", png],
			stdout: "pipe",
			stderr: "pipe",
		});
		assert.equal(decoded.exitCode, 0, new TextDecoder().decode(decoded.stderr));
		assert.match(new TextDecoder().decode(decoded.stdout), /"hello": "json"/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("CLI root help lists common options and examples", () => {
	const help = Bun.spawnSync({
		cmd: [process.execPath, cliPath],
		stdout: "pipe",
		stderr: "pipe",
	});
	assert.equal(help.exitCode, 0, new TextDecoder().decode(help.stderr));

	const output = new TextDecoder().decode(help.stdout);
	assert.match(output, /Shared options:/);
	assert.match(output, /-c, --codec <codec>/);
	assert.match(output, /-k, --key <key>/);
	assert.match(output, /Common encode options:/);
	assert.match(output, /-e, --embed <mode>/);
	assert.match(output, /-s, --source-png <path>/);
	assert.match(output, /-W, --width <px>/);
	assert.match(output, /-H, --height <px>/);
	assert.match(output, /-z, --compression <mode>/);
	assert.match(output, /-p, --protection <mode>/);
	assert.match(output, /-m, --metadata <json>/);
	assert.match(output, /pngpack encode payload\.json payload\.png -c json -e pixels -W 128 -H 128/);
	assert.match(output, /pngpack encode payload\.json embedded\.png -c json -e chunks -s source\.png/);
	assert.match(output, /pngpack decode payload\.png decoded\.json -c json/);
});

test("CLI encode help lists all encode modes and options", () => {
	const help = Bun.spawnSync({
		cmd: [process.execPath, cliPath, "help", "encode"],
		stdout: "pipe",
		stderr: "pipe",
	});
	assert.equal(help.exitCode, 0, new TextDecoder().decode(help.stderr));

	const output = new TextDecoder().decode(help.stdout);
	assert.match(output, /pngpack encode --embed pixels \[--width <px>\] \[--height <px>\] \[options\] \[input\] \[output\]/);
	assert.match(output, /pngpack encode --embed chunks --source-png <path> \[options\] \[input\] \[output\]/);
	assert.match(output, /-c, --codec <codec>/);
	assert.match(output, /-z, --compression <mode>/);
	assert.match(output, /-p, --protection <mode>/);
	assert.match(output, /-k, --key <key>/);
	assert.match(output, /-m, --metadata <json>/);
	assert.match(output, /-e, --embed <mode>/);
	assert.match(output, /-s, --source-png <path>/);
	assert.match(output, /-W, --width <px>/);
	assert.match(output, /-H, --height <px>/);
	assert.match(output, /pngpack encode payload\.json payload\.png -c json -e pixels -W 128 -H 128/);
	assert.match(output, /pngpack encode payload\.json embedded\.png -c json -e chunks -s source\.png/);
	assert.match(output, /pngpack encode secret\.bin secret\.png -z deflate -p aes-gcm -k pass:demo/);
});

test("CLI decode help includes decode examples", () => {
	const help = Bun.spawnSync({
		cmd: [process.execPath, cliPath, "help", "decode"],
		stdout: "pipe",
		stderr: "pipe",
	});
	assert.equal(help.exitCode, 0, new TextDecoder().decode(help.stderr));

	const output = new TextDecoder().decode(help.stdout);
	assert.match(output, /-c, --codec <codec>/);
	assert.match(output, /-k, --key <key>/);
	assert.match(output, /pngpack decode carrier\.png output\.bin/);
	assert.match(output, /pngpack decode embedded\.png decoded\.json -c json/);
	assert.match(output, /pngpack decode secret\.png secret\.bin -k pass:demo/);
});

test("CLI short flags work for encode and decode", () => {
	const dir = mkdtempSync(join(tmpdir(), "pngpack-cli-short-"));
	try {
		const input = join(dir, "payload.json");
		const png = join(dir, "payload.png");
		const output = join(dir, "decoded.json");

		writeFileSync(input, JSON.stringify({ hello: "short", count: 1 }));

		const encoded = Bun.spawnSync({
			cmd: [process.execPath, cliPath, "encode", input, png, "-c", "json", "-e", "pixels", "-W", "64", "-H", "64"],
			stdout: "pipe",
			stderr: "pipe",
		});
		assert.equal(encoded.exitCode, 0, new TextDecoder().decode(encoded.stderr));

		const decoded = Bun.spawnSync({
			cmd: [process.execPath, cliPath, "decode", png, output, "-c", "json"],
			stdout: "pipe",
			stderr: "pipe",
		});
		assert.equal(decoded.exitCode, 0, new TextDecoder().decode(decoded.stderr));
		assert.deepEqual(JSON.parse(readFileSync(output, "utf8")), { hello: "short", count: 1 });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
