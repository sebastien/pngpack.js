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
