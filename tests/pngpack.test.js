import { test } from "bun:test";
import assert from "node:assert/strict";

import {
	addCodec,
	decode,
	dims,
	extractChunks,
	pack,
	unpack,
	encode,
	} from "../src/js/pngpack.js";

const decoder = new TextDecoder();

test("pack/unpack round-trip bytes", async () => {
	const payload = new TextEncoder().encode("hello world");
	const container = await pack(payload, {
		codec: "bytes",
		compression: "deflate",
		metadata: { name: "greeting" },
	});
	const unpacked = await unpack(container);

	assert.equal(decoder.decode(unpacked.payloadBytes), "hello world");
	assert.equal(unpacked.codec, "bytes");
	assert.equal(unpacked.compression, "deflate");
	assert.deepEqual(unpacked.metadata, { name: "greeting" });
});

test("encode/decode chunk mode round-trip JSON", async () => {
	const input = { a: 1, b: "two", nested: { ok: true } };
	const png = await encode(input, {
		embed: "chunks",
		metadata: { name: "chunked" },
	});
	const decoded = await decode(png);

	assert.deepEqual(decoded.value, input);
	assert.equal(decoded.embed, "chunks");
	assert.equal(decoded.metadata?.name, "chunked");
	assert.equal(decoded.metadata?.codec, "json");
	assert.equal(decoded.metadata?.compression, "deflate");
	assert.equal(decoded.metadata?.protection, "none");
});

test("encode/decode pixel mode round-trip JSON", async () => {
	const input = { x: 42, values: [1, 2, 3] };
	const png = await encode(input, { embed: "pixels" });
	const decoded = await decode(png);

	assert.deepEqual(decoded.value, input);
	assert.equal(decoded.embed, "pixels");
	assert.equal(decoded.metadata?.codec, "json");
});

test("XOR protection round-trip", async () => {
	const input = { hidden: true };
	const png = await encode(input, {
		embed: "pixels",
		protection: "xor",
		key: "key",
	});
	const decoded = await decode(png, { key: "key" });

	assert.deepEqual(decoded.value, input);
	assert.equal(decoded.protection, "xor");
});

test("AES-GCM protection round-trip", async () => {
	const input = { secret: "classified" };
	const key = "0123456789abcdef";
	const png = await encode(input, {
		embed: "chunks",
		protection: "aes-gcm",
		key,
	});
	const decoded = await decode(png, { key });

	assert.deepEqual(decoded.value, input);
	assert.equal(decoded.protection, "aes-gcm");
});

test("repeated pnGD chunks are emitted for large payloads", async () => {
	const payload = new Uint8Array(200000);
	for (let offset = 0; offset < payload.length; offset += 65536) {
		crypto.getRandomValues(payload.subarray(offset, Math.min(offset + 65536, payload.length)));
	}

	const png = await encode(payload, {
		embed: "chunks",
		codec: "bytes",
		compression: "none",
	});
	const chunkText = decoder.decode(png);
	const count = (chunkText.match(/pnGD/g) || []).length;
	const extracted = await extractChunks(png);
	const unpacked = await unpack(extracted);

	assert.ok(count > 1);
	assert.equal(unpacked.payloadBytes.length, payload.length);
	assert.deepEqual(unpacked.payloadBytes, payload);
});

test("custom codec registration works", async () => {
	addCodec({
		name: "upper-text",
		encode(value) {
			return new TextEncoder().encode(String(value).toUpperCase());
		},
		decode(bytes) {
			return decoder.decode(bytes).toLowerCase();
		},
	});

	const png = await encode("hello", {
		codec: "upper-text",
		embed: "chunks",
		compression: "none",
	});
	const decoded = await decode(png);

	assert.equal(decoded.value, "hello");
	assert.equal(decoded.codec, "upper-text");
});

test("dims returns enough RGB capacity", () => {
	const result = dims(1000);
	assert.ok(result.capacity >= 1000);
	assert.equal(result.capacity, result.width * result.height * 3);
});
