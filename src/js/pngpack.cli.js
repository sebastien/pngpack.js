#!/usr/bin/env bun

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";

const VERSION = "1.0.0";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const selfDir = dirname(realpathSync(fileURLToPath(import.meta.url)));
const api = await import(pathToFileURL(join(selfDir, "pngpack.js")).href);

const ROOT_HELP = [
	"pngpack - Encode and decode payloads inside PNG images",
	"",
	"Usage:",
	"  pngpack <command> [options] [input] [output]",
	"  pngpack help [command]",
	"",
	"Commands:",
	"  encode   Encode a payload into PNG bytes",
	"  decode   Decode a payload from PNG bytes",
	"",
	"Shared options:",
	"  -i, --input <input>         Input file or '-' for stdin",
	"  -o, --output <output>       Output file or '-' for stdout",
	"  -c, --codec <codec>         Payload codec / decode codec hint",
	"  -k, --key <key>             Protection key",
	"",
	"Common encode options:",
	"  -e, --embed <mode>          Embed mode (auto, pixels, chunks)",
	"  -s, --source-png <path>     Source PNG for chunk embedding",
	"  -W, --width <px>            Pixel carrier width",
	"  -H, --height <px>           Pixel carrier height",
	"  -z, --compression <mode>    Compression mode (none, deflate)",
	"  -p, --protection <mode>     Protection mode (none, xor, aes-gcm)",
	"  -m, --metadata <json>       Metadata JSON",
	"",
	"Global flags:",
	"  -h, --help                  Print help",
	"  -V, --version               Print version",
	"",
	"Examples:",
	"  pngpack encode payload.json payload.png -c json -e pixels -W 128 -H 128",
	"  pngpack encode payload.json embedded.png -c json -e chunks -s source.png",
	"  pngpack decode payload.png decoded.json -c json",
	"",
	"Use 'pngpack help encode' or 'pngpack help decode' for command details.",
].join("\n");

const ENCODE_HELP = [
	"pngpack encode - Encode a payload into PNG bytes",
	"",
	"Usage:",
	"  pngpack encode [options] [input] [output]",
	"  pngpack encode --embed pixels [--width <px>] [--height <px>] [options] [input] [output]",
	"  pngpack encode --embed chunks --source-png <path> [options] [input] [output]",
	"",
	"Flags:",
	"  -i, --input <input>         Input file or '-' for stdin",
	"  -o, --output <output>       Output file or '-' for stdout",
	"  -c, --codec <codec>         Payload codec (bytes, json, or registered codec)",
	"                               JSON files are auto-detected by .json extension",
	"  -z, --compression <mode>    Compression mode (none, deflate)",
	"  -p, --protection <mode>     Protection mode (none, xor, aes-gcm)",
	"  -k, --key <key>             Protection key",
	"  -m, --metadata <json>       Metadata JSON",
	"  -e, --embed <mode>          Embed mode (auto, pixels, chunks)",
	"  -s, --source-png <path>     Source PNG for chunk embedding",
	"  -W, --width <px>            Pixel carrier width",
	"  -H, --height <px>           Pixel carrier height",
	"  -h, --help                  Print help",
	"",
	"Examples:",
	"  pngpack encode payload.bin carrier.png",
	"  pngpack encode payload.json payload.png -c json -e pixels -W 128 -H 128",
	"  pngpack encode payload.json embedded.png -c json -e chunks -s source.png",
	"  pngpack encode secret.bin secret.png -z deflate -p aes-gcm -k pass:demo",
].join("\n");

const DECODE_HELP = [
	"pngpack decode - Decode a payload from PNG bytes",
	"",
	"Usage:",
	"  pngpack decode [options] [input] [output]",
	"",
	"Flags:",
	"  -i, --input <input>         Input file or '-' for stdin",
	"  -o, --output <output>       Output file or '-' for stdout",
	"  -c, --codec <codec>         Override codec hint",
	"                               JSON files are auto-detected by .json extension",
	"  -k, --key <key>             Protection key",
	"  -h, --help                  Print help",
	"",
	"Examples:",
	"  pngpack decode carrier.png output.bin",
	"  pngpack decode embedded.png decoded.json -c json",
	"  pngpack decode secret.png secret.bin -k pass:demo",
].join("\n");

if (isEntryPoint()) {
	const code = await main(process.argv.slice(2));
	if (code !== 0) {
		process.exitCode = code;
	}
}

export async function main(argv = []) {
	try {
		const parsed = parseCommand(argv);
		if (parsed.kind === "help") {
			writeText(`${helpText(parsed.command)}\n`);
			return 0;
		}
		if (parsed.kind === "version") {
			writeText(`${VERSION}\n`);
			return 0;
		}
		if (parsed.kind === "encode") {
			await runEncode(parsed.options);
			return 0;
		}
		if (parsed.kind === "decode") {
			await runDecode(parsed.options);
			return 0;
		}
		throw new Error(`Unknown command: ${parsed.kind}`);
	} catch (error) {
		writeError(error);
		return 1;
	}
}

export function parseCommand(argv) {
	if (!argv.length) {
		return { kind: "help", command: null };
	}
	const [head, ...tail] = argv;
	if (head === "-h" || head === "--help") {
		return { kind: "help", command: null };
	}
	if (head === "-V" || head === "--version") {
		return { kind: "version" };
	}
	if (head === "help") {
		return { kind: "help", command: tail[0] ?? null };
	}
	if (head === "encode" || head === "decode") {
		return { kind: head, options: parseSubcommand(head, tail) };
	}
	throw new Error(`Unknown command: ${head}`);
}

export function parseSubcommand(command, argv) {
	const options = {
		input: null,
		output: null,
		codec: null,
		compression: undefined,
		protection: undefined,
		key: undefined,
		metadata: undefined,
		embed: undefined,
		sourcePng: undefined,
		width: undefined,
		height: undefined,
		help: false,
	};
	const positionals = [];

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "-h" || arg === "--help") {
			options.help = true;
			continue;
		}
		if (arg === "-i" || arg === "--input") {
			options.input = takeValue(argv, ++i, arg);
			continue;
		}
		if (arg === "-o" || arg === "--output") {
			options.output = takeValue(argv, ++i, arg);
			continue;
		}
		if (arg === "-c" || arg === "--codec") {
			options.codec = takeValue(argv, ++i, arg);
			continue;
		}
		if (arg === "-z" || arg === "--compression") {
			options.compression = takeValue(argv, ++i, arg);
			continue;
		}
		if (arg === "-p" || arg === "--protection") {
			options.protection = takeValue(argv, ++i, arg);
			continue;
		}
		if (arg === "-k" || arg === "--key") {
			options.key = takeValue(argv, ++i, arg);
			continue;
		}
		if (arg === "-m" || arg === "--metadata") {
			options.metadata = takeValue(argv, ++i, arg);
			continue;
		}
		if (arg === "-e" || arg === "--embed") {
			options.embed = takeValue(argv, ++i, arg);
			continue;
		}
		if (arg === "-s" || arg === "--source-png") {
			options.sourcePng = takeValue(argv, ++i, arg);
			continue;
		}
		if (arg === "-W" || arg === "--width") {
			options.width = parsePositiveInt(takeValue(argv, ++i, arg), arg);
			continue;
		}
		if (arg === "-H" || arg === "--height") {
			options.height = parsePositiveInt(takeValue(argv, ++i, arg), arg);
			continue;
		}
		if (arg === "--") {
			positionals.push(...argv.slice(i + 1));
			break;
		}
		if (arg.startsWith("-")) {
			throw new Error(`Unknown flag: ${arg}`);
		}
		positionals.push(arg);
	}

	if (positionals[0] && !options.input) {
		options.input = positionals[0];
	}
	if (positionals[1] && !options.output) {
		options.output = positionals[1];
	}
	if (positionals.length > 2) {
		throw new Error(`Too many positional arguments for ${command}`);
	}
	if (command === "encode" && options.metadata != null) {
		options.metadata = parseJsonOption(options.metadata, "--metadata");
	}
	return options;
}

export function helpText(command) {
	if (command === "encode") {
		return ENCODE_HELP;
	}
	if (command === "decode") {
		return DECODE_HELP;
	}
	return ROOT_HELP;
}

async function runEncode(options) {
	if (options.help) {
		writeText(`${ENCODE_HELP}\n`);
		return;
	}
	const source = await readPayloadInput(options.input, options.codec);
	const sourcePng = options.sourcePng
		? await readBinaryFile(options.sourcePng)
		: undefined;
	const png = await api.encode(source, {
		codec: options.codec ?? undefined,
		compression: options.compression ?? undefined,
		protection: options.protection ?? undefined,
		key: options.key,
		metadata: options.metadata ?? undefined,
		embed: options.embed ?? undefined,
		sourcePng,
		width: options.width,
		height: options.height,
		output: "png-bytes",
	});
	await writeOutput(png, options.output);
}

async function runDecode(options) {
	if (options.help) {
		writeText(`${DECODE_HELP}\n`);
		return;
	}
	const source = await readBinaryFile(options.input);
	const decoded = await api.decode(source, {
		codec: options.codec ?? undefined,
		key: options.key,
	});
	const value = decoded.value;
	if (value instanceof Uint8Array) {
		await writeOutput(value, options.output);
		return;
	}
	await writeOutput(`${JSON.stringify(value, null, 2)}\n`, options.output);
}

async function readPayloadInput(input, codec) {
	if (!input || input === "-") {
		return codec === "json"
			? parseJsonOption(await readStdinText(), "stdin")
			: await readStdinBytes();
	}
	if (codec === "json" || shouldReadJson(input, codec)) {
		return JSON.parse(await Bun.file(input).text());
	}
	return await Bun.file(input).bytes();
}

function shouldReadJson(input, codec) {
	if (codec) {
		return false;
	}
	return input.toLowerCase().endsWith(".json");
}

async function readBinaryFile(path) {
	if (!path || path === "-") {
		return await readStdinBytes();
	}
	return await Bun.file(path).bytes();
}

async function writeOutput(value, output) {
	if (!output || output === "-") {
		return writeToStdout(value);
	}
	return Bun.write(output, value);
}

async function readStdinBytes() {
	const chunks = [];
	for await (const chunk of process.stdin) {
		chunks.push(toUint8Array(chunk));
	}
	return concat(chunks);
}

async function readStdinText() {
	return textDecoder.decode(await readStdinBytes());
}

function writeToStdout(value) {
	if (typeof value === "string") {
		process.stdout.write(value);
		return;
	}
	process.stdout.write(Buffer.from(value));
}

function writeText(value) {
	process.stdout.write(value);
}

function writeError(error) {
	if (error?.name === "PngError") {
		process.stderr.write(`${error.code}: ${error.message}\n`);
		return;
	}
	const message = error instanceof Error ? error.message : String(error);
	process.stderr.write(`${message}\n`);
}

function takeValue(argv, index, flag) {
	const value = argv[index];
	if (value == null || value.startsWith("-")) {
		throw new Error(`Missing value for ${flag}`);
	}
	return value;
}

function parsePositiveInt(value, flag) {
	const n = Number.parseInt(value, 10);
	if (!Number.isFinite(n) || n <= 0) {
		throw new Error(`Invalid value for ${flag}: ${value}`);
	}
	return n;
}

function parseJsonOption(value, flag) {
	try {
		return JSON.parse(value);
	} catch {
		throw new Error(`Invalid JSON for ${flag}`);
	}
}

function concat(chunks) {
	const size = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
	const out = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.length;
	}
	return out;
}

function toUint8Array(chunk) {
	if (chunk instanceof Uint8Array) {
		return chunk;
	}
	if (typeof chunk === "string") {
		return textEncoder.encode(chunk);
	}
	return new Uint8Array(chunk);
}

function isEntryPoint() {
	const entry = process.argv[1];
	if (!entry) {
		return false;
	}
	try {
		return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return false;
	}
}
