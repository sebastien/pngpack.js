import { test } from "bun:test";
import assert from "node:assert/strict";

import pngpack, {
	chunk,
	codec,
	decode,
	encode,
	pack,
	pixel,
	png,
	unchunk,
	unpack,
	unpixel,
	unpng,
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
	const carrier = await encode(input, {
		embed: "chunks",
		metadata: { name: "chunked" },
	});
	const decoded = await decode(carrier);

	assert.deepEqual(decoded.value, input);
	assert.equal(decoded.embed, "chunks");
	assert.equal(decoded.metadata?.name, "chunked");
	assert.equal(decoded.metadata?.codec, "json");
	assert.equal(decoded.metadata?.compression, "deflate");
	assert.equal(decoded.metadata?.protection, "none");
});

test("encode/decode pixel mode round-trip JSON", async () => {
	const input = { x: 42, values: [1, 2, 3] };
	const carrier = await encode(input, { embed: "pixels" });
	const decoded = await decode(carrier);

	assert.deepEqual(decoded.value, input);
	assert.equal(decoded.embed, "pixels");
	assert.equal(decoded.metadata?.codec, "json");
});

test("XOR protection round-trip", async () => {
	const input = { hidden: true };
	const carrier = await encode(input, {
		embed: "pixels",
		protection: "xor",
		key: "key",
	});
	const decoded = await decode(carrier, { key: "key" });

	assert.deepEqual(decoded.value, input);
	assert.equal(decoded.protection, "xor");
});

test("AES-GCM protection round-trip", async () => {
	const input = { secret: "classified" };
	const key = "0123456789abcdef";
	const carrier = await encode(input, {
		embed: "chunks",
		protection: "aes-gcm",
		key,
	});
	const decoded = await decode(carrier, { key });

	assert.deepEqual(decoded.value, input);
	assert.equal(decoded.protection, "aes-gcm");
});

test("chunk/unchunk round-trip container bytes", async () => {
	const payload = new Uint8Array(200000);
	for (let offset = 0; offset < payload.length; offset += 65536) {
		crypto.getRandomValues(payload.subarray(offset, Math.min(offset + 65536, payload.length)));
	}

	const container = await pack(payload, {
		codec: "bytes",
		compression: "none",
	});
	const base = await png(4, 4, new Uint8Array(4 * 4 * 4).fill(255));
	const carrier = await chunk(container, base);
	const chunkText = decoder.decode(carrier);
	const count = (chunkText.match(/pnGD/g) || []).length;
	const extracted = await unchunk(carrier);
	const unpacked = await unpack(extracted);

	assert.ok(count > 1);
	assert.equal(unpacked.payloadBytes.length, payload.length);
	assert.deepEqual(unpacked.payloadBytes, payload);
});

test("pixel/unpixel round-trip container bytes", async () => {
	const container = await pack(new TextEncoder().encode("pixel payload"), {
		codec: "bytes",
		compression: "none",
	});
	const carrier = await pixel(container);
	const extracted = await unpixel(carrier.pngBytes);

	assert.deepEqual(extracted, container);
});

test("png/unpng round-trip RGBA", async () => {
	const rgba = new Uint8Array([
		255, 0, 0, 255,
		0, 255, 0, 255,
		0, 0, 255, 255,
		255, 255, 255, 255,
	]);
	const bytes = await png(2, 2, rgba);
	const decoded = await unpng(bytes);

	assert.equal(decoded.width, 2);
	assert.equal(decoded.height, 2);
	assert.deepEqual(decoded.rgba, rgba);
});

test("codec registration and lookup work", async () => {
	const registered = codec(
		"upper-text",
		(value) => new TextEncoder().encode(String(value).toUpperCase()),
		(bytes) => decoder.decode(bytes).toLowerCase(),
	);

	assert.equal(codec("upper-text"), registered);

	const carrier = await encode("hello", {
		codec: "upper-text",
		embed: "chunks",
		compression: "none",
	});
	const decoded = await decode(carrier);

	assert.equal(decoded.value, "hello");
	assert.equal(decoded.codec, "upper-text");
});

test("salad encoder round-trips with text-initialized vector", () => {
	const seed =
		"Pierre Bourdieu was arguably the most important social theorist of the twentieth century. A French sociologist, he produced during his lifetime scores of empirical studies that laid the foundation for a rich theoretical program. These included studies of French colonialism in Algeria, the education system in France, new forms of state power, and the rise of autonomous artistic and scientific fields. Bourdieu’s research program was grounded in concepts such as habitus, field, forms of capital, and symbolic domination. Although most of these concepts have long historical legacies, Bourdieu elaborated conjoined them in an entirely originzal way, This Handbook assesses Pierred Bourdieu’s legacy from the standpoint of the early twenty-first century.";
	const salad = codec.salad.make(seed);

	const plain = "Hello, World! 42";
	const enc = salad.encode(plain);
	const dec = salad.decode(enc);

	assert.equal(dec, plain);
	assert.notEqual(enc, plain);
});

test("default export auto-encodes payload objects with options", async () => {
	const carrier = await pngpack({ hello: "world" }, { protection: "xor", key: "key" });
	const decoded = await decode(carrier, { key: "key" });

	assert.deepEqual(decoded.value, { hello: "world" });
	assert.equal(decoded.embed, "pixels");
	assert.equal(decoded.protection, "xor");
});

test("default export auto-encodes payload objects without options", async () => {
	const carrier = await pngpack({ hello: "world" });
	const decoded = await decode(carrier);

	assert.deepEqual(decoded.value, { hello: "world" });
	assert.equal(decoded.embed, "pixels");
});


test("default export auto-decodes PNG bytes with options", async () => {
	const carrier = await encode({ hello: "world" }, { embed: "chunks", protection: "xor", key: "key" });
	const decoded = await pngpack(carrier, { key: "key" });

	assert.deepEqual(decoded.value, { hello: "world" });
	assert.equal(decoded.embed, "chunks");
	assert.equal(decoded.protection, "xor");
});

test("default export auto-decodes PNG bytes", async () => {
	const carrier = await encode({ hello: "world" }, { embed: "chunks" });
	const decoded = await pngpack(carrier);

	assert.deepEqual(decoded.value, { hello: "world" });
	assert.equal(decoded.embed, "chunks");
});

test("default export uses second argument as chunk carrier", async () => {
	const base = await png(4, 4, new Uint8Array(4 * 4 * 4).fill(255));
	const carrier = await pngpack({ hello: "carrier" }, base, { codec: "json" });
	const decoded = await decode(carrier);

	assert.deepEqual(decoded.value, { hello: "carrier" });
	assert.equal(decoded.embed, "chunks");
});

test("default export exposes grouped namespaces", async () => {
	const container = await pack(new TextEncoder().encode("grouped"), {
		codec: "bytes",
		compression: "none",
	});
	const carrier = await pngpack.pixels.encode(container);
	const extracted = await pngpack.pixels.decode(carrier.pngBytes);
	const base = await png(4, 4, new Uint8Array(4 * 4 * 4).fill(255));
	const chunked = await pngpack.chunks.encode(container, base);
	const unchunked = await pngpack.chunks.decode(chunked);
	const pngBytes = await pngpack.png.encode(1, 1, new Uint8Array([0, 0, 0, 255]));
	const image = await pngpack.png.decode(pngBytes);

	assert.deepEqual(extracted, container);
	assert.deepEqual(unchunked, container);
	assert.equal(image.width, 1);
	assert.equal(image.height, 1);
	assert.equal(pngpack.codec("upper-text"), codec("upper-text"));
	assert.equal(pngpack.chunk, chunk);
	assert.equal(pngpack.unpng, unpng);
});
