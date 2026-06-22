// Project: pngpack.js
// Author:  Sebastien Pierre
// License: MIT
// Created: 2026-06-09

// Module: pngpack
// Browser-first PNG payload packing utilities.
//
// The library exposes two layers:
// - a packed container format that stores codec, compression, protection,
//   metadata, and payload bytes
// - PNG carrier adapters that embed the container in pixels or custom chunks
//
// Typical usage:
// ```js
// const png = await encode({ hello: "world" }, { embed: "chunks" });
// const decoded = await decode(png);
// ```

// -----------------------------------------------------------------------------
// Shared format constants
// -----------------------------------------------------------------------------

const PNG_SIGNATURE = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const MAGIC = "PNGD";
const VERSION = 1;
const HEADER_SIZE = 24;
const CHUNK_TYPE = "pnGD";
const CHUNK_PAYLOAD_SIZE = 64 * 1024;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// -----------------------------------------------------------------------------
// Codec registry
// -----------------------------------------------------------------------------

const codecs = {
	bytes: {
		name: "bytes",
		encode(v) {
			return toBytes(v);
		},
		decode(v) {
			return v;
		},
	},
	json: {
		name: "json",
		encode(v) {
			return jsonEnc(v);
		},
		decode(v) {
			return JSON.parse(textDecoder.decode(v));
		},
	},
	salad: {
		// Salad is a "word salad" encode that tak
		name: "salad",
		STEPS: [1, 3, 5, 7, 9, 11, 13, 15, 17, 19],
		VECTOR: [],
		vector(t) {
			const r = [];
			for (const c of t)
				if ((c >= "A" && c <= "Z") || (c >= "a" && c <= "z"))
					r.push(c.charCodeAt(0) - (c <= "Z" ? 65 : 97));
			return r;
		},
		make(vector) {
			const key = codecs.salad.vector(vector);
			return {
				encode(v) {
					return codecs.salad.encode(key, v);
				},
				decode(v) {
					return codecs.salad.decode(v, key);
				},
			};
		},
		encode(v, t, d = 1) {
			if (t === undefined) t = codecs.salad.VECTOR;
			const o = [];
			let n = v.length,
				i = t.length % n,
				s = d >= 0 ? 1 : -1;
			for (const c of t) {
				if ((c >= "A" && c <= "Z") || (c >= "a" && c <= "z")) {
					const x = c.charCodeAt(0) - (c <= "Z" ? 65 : 97);
					o.push(
						String.fromCharCode(
							(c <= "Z" ? 65 : 97) + ((((x + s * (v[i] % 26)) % 26) + 26) % 26),
						),
					);
				} else o.push(c);
				i = (i + codecs.salad.STEPS[v[i] % codecs.salad.STEPS.length]) % n;
			}
			return o.join("");
		},
		decode(text, key, d = 1) {
			return codecs.salad.encode(key, text, -d);
		},
	},
};

// -----------------------------------------------------------------------------
// Public types and registry
// -----------------------------------------------------------------------------

// Type: PngError
// Error type used by the encoder and decoder.
// - code: string - stable machine-readable error code
// - message: string - human-readable failure description
class PngError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "PngError";
		this.code = code;
	}
}

// Function: codec
// Registers or looks up a codec by name.
//
// `codec(name)` returns the registered codec.
// `codec(name, encode, decode)` registers a codec under `name`.
//
// Example:
// ```js
// codec(
// 	"upper-text",
// 	(value) => new TextEncoder().encode(String(value).toUpperCase()),
// 	(bytes) => new TextDecoder().decode(bytes).toLowerCase(),
// );
// ```
function addCodec(codec) {
	if (!codec || typeof codec.name !== "string") {
		throw new TypeError("Codec must have a string name");
	}
	if (
		typeof codec.encode !== "function" ||
		typeof codec.decode !== "function"
	) {
		throw new TypeError("Codec must provide encode and decode functions");
	}
	codecs[codec.name] = codec;
}

function codec(name, encode, decode) {
	if (encode === undefined && decode === undefined) {
		return getCodec(name);
	}
	if (encode === undefined || decode === undefined) {
		throw new TypeError(
			"codec(name) queries a codec and codec(name, encode, decode) registers one",
		);
	}
	addCodec({ name, encode, decode });
	return getCodec(name);
}

codec.salad = codecs.salad;

// Function: dims
// Returns minimal image dimensions for `byteLength` payload bytes.
//
// `channels` may be `"rgb"` or `"rgba"`.
function dims(byteLength, channels = "rgb") {
	const n = channels === "rgba" ? 4 : 3;
	const pixels = Math.max(1, Math.ceil(byteLength / n));
	const width = Math.ceil(Math.sqrt(pixels));
	const height = Math.ceil(pixels / width);
	return { width, height, capacity: width * height * n };
}

// Function: pipe
// Composes multiple pipeline stages into a single encoder/decoder.
//
// Each pass must implement `encode(value, options, state)` and
// `decode(value, options, state)`.
//
// Example:
// ```js
// const customPipe = pipe(Codec, Compress, Pack);
// ```
function pipe(...passes) {
	return {
		passes,
		async encode(v, options = {}, state = {}) {
			let r = v;
			for (const pass of passes) {
				r = await pass.encode(r, options, state);
			}
			return r;
		},
		async decode(v, options = {}, state = {}) {
			let r = v;
			for (let i = passes.length - 1; i >= 0; i -= 1) {
				r = await passes[i].decode(r, options, state);
			}
			return r;
		},
	};
}

// -----------------------------------------------------------------------------
// Pipeline stages
// -----------------------------------------------------------------------------

// Object: Codec
// Pipeline stage that applies the selected payload codec.
const Codec = {
	async encode(v, options, state) {
		const name = state.codec ?? pickCodec(v, options.codec);
		const codec = getCodec(name);
		state.codec = name;
		const bytes = await Promise.resolve(codec.encode(v));
		state.orig = bytes.length;
		return bytes;
	},
	async decode(v, options, state) {
		state.payloadBytes = v;
		const name = options.codec ?? state.codec ?? "bytes";
		state.codec = name;
		if (name === "bytes") {
			return v;
		}
		const codec = getCodec(name);
		return Promise.resolve(codec.decode(v));
	},
};

// Object: Compress
// Pipeline stage that applies payload compression.
const Compress = {
	async encode(v, options, state) {
		const mode = state.compression ?? options.compression ?? "deflate";
		state.compression = mode;
		return compress(v, mode);
	},
	async decode(v, _options, state) {
		const mode = state.compression ?? "deflate";
		const bytes = await decompress(v, mode);
		state.payloadBytes = bytes;
		return bytes;
	},
};

// Object: Protect
// Pipeline stage that applies payload protection.
const Protect = {
	async encode(v, options, state) {
		const mode = state.protection ?? options.protection ?? "none";
		state.protection = mode;
		const r = await protect(v, mode, options.key);
		state.params = r.params;
		return r.bytes;
	},
	async decode(v, options, state) {
		const mode = state.protection ?? "none";
		return unprotect(v, mode, options.key, state.params ?? new Uint8Array(0));
	},
};

// Object: Pack
// Pipeline stage that serializes container headers and metadata.
const Pack = {
	async encode(v, options, state) {
		const meta = normMeta(options.metadata ?? {});
		const metaBytes = jsonEnc(meta);
		const params = state.params ?? new Uint8Array(0);
		const h = new Uint8Array(HEADER_SIZE);
		state.metadata = meta;
		state.embed = state.embed ?? options.embed ?? "pixels";
		writeAscii(h, 0, MAGIC);
		h[4] = VERSION;
		h[5] = flags(
			state.codec ?? "bytes",
			state.compression ?? "deflate",
			state.protection ?? "none",
			state.embed,
		);
		writeU16(h, 6, HEADER_SIZE + metaBytes.length + params.length);
		writeU32(h, 8, metaBytes.length);
		writeU32(h, 12, v.length);
		writeU32(h, 16, state.orig ?? v.length);
		writeU32(h, 20, 0);
		return join([h, metaBytes, params, v]);
	},
	async decode(v, _options, state) {
		const bytes = toBytes(v);
		if (bytes.length < HEADER_SIZE) {
			throw new PngError("TRUNCATED_CONTAINER", "Container is too short");
		}
		if (readAscii(bytes, 0, 4) !== MAGIC) {
			throw new PngError("BAD_MAGIC", "Container magic mismatch");
		}
		if (bytes[4] !== VERSION) {
			throw new PngError(
				"UNSUPPORTED_VERSION",
				`Unsupported version ${bytes[4]}`,
			);
		}
		const headLen = readU16(bytes, 6);
		const metaLen = readU32(bytes, 8);
		const bodyLen = readU32(bytes, 12);
		const origLen = readU32(bytes, 16);
		if (headLen < HEADER_SIZE || bytes.length < headLen + bodyLen) {
			throw new PngError("TRUNCATED_CONTAINER", "Container data is truncated");
		}
		const metaStart = HEADER_SIZE;
		const metaEnd = metaStart + metaLen;
		if (metaEnd > headLen) {
			throw new PngError("TRUNCATED_CONTAINER", "Metadata extends past header");
		}
		const meta = metaLen ? jsonDec(bytes.subarray(metaStart, metaEnd)) : null;
		const d = unflags(bytes[5], meta);
		state.codec = d.codec;
		state.compression = d.compression;
		state.protection = d.protection;
		state.embed = d.embed;
		state.metadata = meta;
		state.orig = origLen;
		state.params = bytes.subarray(metaEnd, headLen);
		return bytes.subarray(headLen, headLen + bodyLen);
	},
};

// Object: Chunk
// Pipeline stage that embeds or extracts payload bytes from PNG chunks.
const Chunk = {
	async encode(v, options, state) {
		const src = options.sourcePng
			? await toBytesAsync(options.sourcePng)
			: await solidPng(1, 1, new Uint8Array([255, 255, 255, 255]));
		return putChunks(v, src, state.metadata ?? null);
	},
	async decode(v) {
		return getChunks(v);
	},
};

// Object: Pixel
// Pipeline stage that embeds or extracts payload bytes in image pixels.
const Pixel = {
	async encode(v, options) {
		const bytes = toBytes(v);
		const size =
			options.width && options.height
				? {
						width: options.width,
						height: options.height,
						capacity: options.width * options.height * 3,
					}
				: dims(bytes.length, "rgb");
		if (size.capacity < bytes.length) {
			throw new PngError(
				"INSUFFICIENT_CAPACITY",
				"Image dimensions are too small",
			);
		}
		const rgba = new Uint8Array(size.width * size.height * 4);
		rgba.fill(255);
		for (let i = 0, j = 0; i < bytes.length; ) {
			rgba[j++] = bytes[i++] ?? 0;
			rgba[j++] = bytes[i++] ?? 0;
			rgba[j++] = bytes[i++] ?? 0;
			j += 1;
		}
		for (let i = bytes.length; i < size.capacity; i += 1) {
			rgba[Math.floor(i / 3) * 4 + (i % 3)] = rand();
		}
		return {
			pngBytes: await png(size.width, size.height, rgba),
			width: size.width,
			height: size.height,
			rgba,
		};
	},
	async decode(v) {
		if (v instanceof Uint8Array || v instanceof ArrayBuffer) {
			return trim(rgbFromRgba((await unpng(toBytes(v))).rgba));
		}
		return trim(rgbFromRgba((await toImageData(v)).data));
	},
};

// Object: Out
// Pipeline stage that adapts PNG bytes to the requested output format.
const Out = {
	async encode(v, options) {
		if (options.output === "image-data") {
			if (!v?.rgba) {
				throw new PngError(
					"INVALID_SOURCE",
					"ImageData output requires pixel embedding",
				);
			}
			if (typeof ImageData === "undefined") {
				throw new PngError(
					"INVALID_SOURCE",
					"ImageData is unavailable in this environment",
				);
			}
			return new ImageData(new Uint8ClampedArray(v.rgba), v.width, v.height);
		}
		const bytes = v?.pngBytes ?? v;
		return out(bytes, options.output ?? "png-bytes");
	},
	async decode(v) {
		const bytes = await maybeReadBytes(v);
		return bytes ?? v;
	},
};

const packPipe = pipe(Compress, Protect, Pack);
const chunkPipe = pipe(Codec, Compress, Protect, Pack, Chunk, Out);
const pixelPipe = pipe(Codec, Compress, Protect, Pack, Pixel, Out);

// -----------------------------------------------------------------------------
// High-level API
// -----------------------------------------------------------------------------

// Function: encode
// Encodes `input` into a PNG carrier.
//
// `options.embed` may be `"pixels"`, `"chunks"`, or `"auto"`.
// Default codec selection is `bytes` for byte-like input and `json` otherwise.
//
// Example:
// ```js
// const png = await encode({ hello: "world" }, { embed: "chunks" });
// ```
async function encode(input, options = {}) {
	const state = {
		codec: pickCodec(input, options.codec),
		embed: await pickEmbed(options.embed ?? "auto", options.sourcePng),
	};
	const meta = {
		...(options.metadata ?? {}),
		codec: state.codec,
		compression: options.compression ?? "deflate",
		protection: options.protection ?? "none",
		embed: state.embed,
	};
	const pipe = state.embed === "chunks" ? chunkPipe : pixelPipe;
	return pipe.encode(
		input,
		{ ...options, metadata: meta, embed: state.embed },
		state,
	);
}

// Function: decode
// Decodes a PNG carrier or container into its original value.
//
// When raw PNG bytes are available, chunk extraction is tried before pixel
// extraction.
//
// Example:
// ```js
// const decoded = await decode(pngBytes);
// ```
async function decode(source, options = {}) {
	const raw = await maybeReadBytes(source);
	if (raw) {
		try {
			return await decodeVia(chunkPipe, raw, options);
		} catch (error) {
			if (!(error instanceof PngError) || error.code !== "PAYLOAD_NOT_FOUND") {
				throw error;
			}
			return decodeVia(pixelPipe, raw, options);
		}
	}
	return decodeVia(pixelPipe, source, options);
}

async function decodeVia(pipe, source, options) {
	const state = {};
	const value = await pipe.decode(source, options, state);
	return {
		value,
		metadata: state.metadata ?? null,
		codec: state.codec ?? options.codec ?? "bytes",
		compression: state.compression ?? "deflate",
		protection: state.protection ?? "none",
		embed: state.embed ?? "pixels",
		payloadBytes: state.payloadBytes ?? toBytes(value),
	};
}

// Function: pack
// Encodes a payload into the carrier-independent container format.
//
// The returned bytes are suitable for `chunk()` or `pixel()`.
//
// Example:
// ```js
// const container = await pack(new Uint8Array([1, 2, 3]));
// ```
async function pack(payload, options = {}) {
	const state = {
		codec: options.codec ?? "bytes",
		compression: options.compression ?? "deflate",
		protection: options.protection ?? "none",
		embed: options.embed ?? "pixels",
		orig: toBytes(payload).length,
	};
	return packPipe.encode(payload, options, state);
}

// Function: unpack
// Decodes a carrier-independent container back into payload bytes.
//
// Example:
// ```js
// const { payloadBytes } = await unpack(container);
// ```
async function unpack(container, options = {}) {
	const state = {};
	const payloadBytes = await packPipe.decode(container, options, state);
	if ((state.orig ?? payloadBytes.length) !== payloadBytes.length) {
		throw new PngError(
			"DECODE_FAILED",
			`Decoded payload length mismatch: expected ${state.orig}, got ${payloadBytes.length}`,
		);
	}
	return {
		value: payloadBytes,
		metadata: state.metadata ?? null,
		codec: state.codec ?? options.codec ?? "bytes",
		compression: state.compression ?? "deflate",
		protection: state.protection ?? "none",
		embed: state.embed ?? "pixels",
		payloadBytes,
	};
}

// Function: chunk
// Embeds `container` bytes into repeated custom PNG chunks inside `carrier`.
async function chunk(container, carrier, options = {}) {
	return Chunk.encode(
		container,
		{ ...options, sourcePng: carrier },
		{ metadata: options.metadata ?? null },
	);
}

// Function: unchunk
// Extracts embedded container bytes from custom PNG chunks.
async function unchunk(carrier) {
	return Chunk.decode(carrier, {}, {});
}

// Function: pixel
// Embeds `container` bytes into image pixels.
async function pixel(container, options = {}) {
	return Pixel.encode(container, options, {});
}

// Function: unpixel
// Extracts embedded container bytes from image pixels.
async function unpixel(source) {
	return Pixel.decode(source, {}, {});
}

// -----------------------------------------------------------------------------
// PNG construction and parsing
// -----------------------------------------------------------------------------

// Function: png
// Builds a PNG image from raw RGBA pixels.
async function png(width, height, rgba) {
	const raw = rawRgba(width, height, rgba);
	const idat = await zdef(raw);
	return join([
		PNG_SIGNATURE,
		mkChunk("IHDR", ihdr(width, height, 8, 6)),
		mkChunk("IDAT", idat),
		mkChunk("IEND", new Uint8Array(0)),
	]);
}

// Function: unpng
// Parses a PNG image and returns decoded RGBA pixels.
async function unpng(source) {
	const chunks = parsePng(toBytes(source));
	const h = chunks.find((v) => v.type === "IHDR");
	if (!h) {
		throw new PngError("INVALID_PNG", "PNG is missing IHDR");
	}
	const width = readU32(h.data, 0);
	const height = readU32(h.data, 4);
	const depth = h.data[8];
	const color = h.data[9];
	const comp = h.data[10];
	const filter = h.data[11];
	const interlace = h.data[12];
	if (depth !== 8 || comp !== 0 || filter !== 0 || interlace !== 0) {
		throw new PngError("INVALID_PNG", "Unsupported PNG encoding");
	}
	const bpp = colorBytes(color);
	if (!bpp) {
		throw new PngError("INVALID_PNG", `Unsupported PNG color type ${color}`);
	}
	const idat = join(chunks.filter((v) => v.type === "IDAT").map((v) => v.data));
	const raw = await zinf(idat);
	const stride = width * bpp;
	if (raw.length !== height * (1 + stride)) {
		throw new PngError("INVALID_PNG", "Unexpected decompressed PNG size");
	}
	const data = unfilter(raw, width, height, bpp);
	const rgba = new Uint8Array(width * height * 4);
	for (let i = 0, j = 0; i < data.length; ) {
		if (color === 6) {
			rgba[j++] = data[i++];
			rgba[j++] = data[i++];
			rgba[j++] = data[i++];
			rgba[j++] = data[i++];
			continue;
		}
		if (color === 2) {
			rgba[j++] = data[i++];
			rgba[j++] = data[i++];
			rgba[j++] = data[i++];
			rgba[j++] = 255;
			continue;
		}
		const gray = data[i++];
		rgba[j++] = gray;
		rgba[j++] = gray;
		rgba[j++] = gray;
		rgba[j++] = 255;
	}
	return { width, height, rgba };
}

// -----------------------------------------------------------------------------
// PNG chunk embedding
// -----------------------------------------------------------------------------

async function putChunks(container, png, metadata) {
	const data = toBytes(container);
	const chunks = parsePng(toBytes(png));
	const out = [];
	let has_end = false;
	for (const c of chunks) {
		if (c.type === CHUNK_TYPE || isMetaChunk(c)) {
			continue;
		}
		if (c.type === "IEND") {
			has_end = true;
			for (const v of metaChunks(metadata)) out.push(v);
			for (let i = 0; i < data.length; i += CHUNK_PAYLOAD_SIZE) {
				out.push(mkChunk(CHUNK_TYPE, data.subarray(i, i + CHUNK_PAYLOAD_SIZE)));
			}
		}
		out.push(chunkBytes(c));
	}
	if (!has_end) {
		throw new PngError("INVALID_PNG", "PNG is missing IEND");
	}
	return join([PNG_SIGNATURE, ...out]);
}

async function getChunks(png) {
	const parts = parsePng(toBytes(png))
		.filter((v) => v.type === CHUNK_TYPE)
		.map((v) => v.data);
	if (!parts.length) {
		throw new PngError("PAYLOAD_NOT_FOUND", "PNG payload chunks not found");
	}
	return join(parts);
}

function trim(bytes) {
	const needle = textEncoder.encode(MAGIC);
	const at = find(bytes, needle);
	if (at === -1) {
		throw new PngError("PAYLOAD_NOT_FOUND", "PNG pixel payload not found");
	}
	if (bytes.length < at + HEADER_SIZE) {
		throw new PngError(
			"TRUNCATED_CONTAINER",
			"Pixel payload header is truncated",
		);
	}
	const len = readU16(bytes, at + 6);
	const body = readU32(bytes, at + 12);
	const end = at + len + body;
	if (bytes.length < end) {
		throw new PngError("TRUNCATED_CONTAINER", "Pixel payload is truncated");
	}
	return bytes.subarray(at, end);
}

function rgbFromRgba(data) {
	const rgb = new Uint8Array(Math.floor(data.length / 4) * 3);
	for (let i = 0, j = 0; i < data.length; i += 4) {
		rgb[j++] = data[i];
		rgb[j++] = data[i + 1];
		rgb[j++] = data[i + 2];
	}
	return rgb;
}

function rawRgba(width, height, rgba) {
	if (rgba.length !== width * height * 4) {
		throw new PngError(
			"DECODE_FAILED",
			"RGBA buffer length does not match dimensions",
		);
	}
	const row = width * 4;
	const bytes = new Uint8Array(height * (1 + row));
	for (let y = 0; y < height; y += 1) {
		const at = y * (1 + row);
		bytes[at] = 0;
		bytes.set(rgba.subarray(y * row, (y + 1) * row), at + 1);
	}
	return bytes;
}

function unfilter(raw, width, height, bpp) {
	const stride = width * bpp;
	const out = new Uint8Array(width * height * bpp);
	let src = 0;
	let dst = 0;
	for (let y = 0; y < height; y += 1) {
		const type = raw[src++];
		const row = dst;
		for (let x = 0; x < stride; x += 1) {
			const byte = raw[src++];
			const left = x >= bpp ? out[dst - bpp] : 0;
			const up = y > 0 ? out[row - stride + x] : 0;
			const diag = y > 0 && x >= bpp ? out[row - stride + x - bpp] : 0;
			if (type === 0) out[dst++] = byte;
			else if (type === 1) out[dst++] = (byte + left) & 0xff;
			else if (type === 2) out[dst++] = (byte + up) & 0xff;
			else if (type === 3)
				out[dst++] = (byte + Math.floor((left + up) / 2)) & 0xff;
			else if (type === 4) out[dst++] = (byte + paeth(left, up, diag)) & 0xff;
			else throw new PngError("INVALID_PNG", `Unsupported PNG filter ${type}`);
		}
	}
	return out;
}

// -----------------------------------------------------------------------------
// PNG parsing and chunk helpers
// -----------------------------------------------------------------------------

function paeth(a, b, c) {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	if (pb <= pc) return b;
	return c;
}

function parsePng(bytes) {
	assertPng(bytes);
	const chunks = [];
	for (let i = PNG_SIGNATURE.length; i < bytes.length; ) {
		if (i + 12 > bytes.length) {
			throw new PngError("INVALID_PNG", "PNG chunk header is truncated");
		}
		const len = readU32(bytes, i);
		const type = readAscii(bytes, i + 4, 4);
		const start = i + 8;
		const end = start + len;
		const next = end + 4;
		if (next > bytes.length) {
			throw new PngError("INVALID_PNG", `PNG chunk ${type} is truncated`);
		}
		chunks.push({
			type,
			data: bytes.slice(start, end),
			crc: readU32(bytes, end),
		});
		i = next;
		if (type === "IEND") {
			break;
		}
	}
	return chunks;
}

function assertPng(bytes) {
	if (bytes.length < PNG_SIGNATURE.length) {
		throw new PngError("INVALID_PNG", "PNG file is too short");
	}
	for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
		if (bytes[i] !== PNG_SIGNATURE[i]) {
			throw new PngError("INVALID_PNG", "PNG signature mismatch");
		}
	}
}

function mkChunk(type, data) {
	const bytes = new Uint8Array(12 + data.length);
	writeU32(bytes, 0, data.length);
	writeAscii(bytes, 4, type);
	bytes.set(data, 8);
	writeU32(
		bytes,
		8 + data.length,
		crc32(bytes.subarray(4, 8 + data.length)) >>> 0,
	);
	return bytes;
}

function chunkBytes(chunk) {
	const bytes = new Uint8Array(12 + chunk.data.length);
	writeU32(bytes, 0, chunk.data.length);
	writeAscii(bytes, 4, chunk.type);
	bytes.set(chunk.data, 8);
	writeU32(bytes, 8 + chunk.data.length, chunk.crc >>> 0);
	return bytes;
}

function isMetaChunk(chunk) {
	if (chunk.type !== "iTXt" || !chunk.data.length) {
		return false;
	}
	const at = chunk.data.indexOf(0);
	if (at === -1) {
		return false;
	}
	return textDecoder.decode(chunk.data.subarray(0, at)).startsWith("pngd.");
}

function metaChunks(metadata) {
	if (!metadata) {
		return [];
	}
	const safe = {
		name: metadata.name,
		mimeType: metadata.mimeType,
		createdAt: metadata.createdAt,
		app: metadata.app,
	};
	const pairs = [
		["pngd.meta", JSON.stringify(safe)],
		["pngd.codec", String(metadata.codec ?? "bytes")],
		["pngd.compression", String(metadata.compression ?? "none")],
		["pngd.protection", String(metadata.protection ?? "none")],
		["pngd.embed", String(metadata.embed ?? "chunks")],
		["pngd.version", String(VERSION)],
	];
	return pairs.map(([k, v]) => mkChunk("iTXt", itxt(k, v)));
}

function itxt(keyword, text) {
	const k = textEncoder.encode(keyword);
	const v = textEncoder.encode(text);
	const bytes = new Uint8Array(k.length + 5 + v.length);
	bytes.set(k, 0);
	let i = k.length;
	bytes[i++] = 0;
	bytes[i++] = 0;
	bytes[i++] = 0;
	bytes[i++] = 0;
	bytes[i++] = 0;
	bytes.set(v, i);
	return bytes;
}

function ihdr(width, height, depth, color) {
	const bytes = new Uint8Array(13);
	writeU32(bytes, 0, width);
	writeU32(bytes, 4, height);
	bytes[8] = depth;
	bytes[9] = color;
	bytes[10] = 0;
	bytes[11] = 0;
	bytes[12] = 0;
	return bytes;
}

function colorBytes(color) {
	if (color === 6) return 4;
	if (color === 2) return 3;
	if (color === 0) return 1;
	return 0;
}

async function protect(bytes, mode, key) {
	if (mode === "none") return { bytes, params: new Uint8Array(0) };
	if (mode === "xor")
		return { bytes: xor(bytes, needKey(key)), params: new Uint8Array(0) };
	if (mode === "aes-gcm") {
		const subtle = needSubtle();
		const iv = crypto.getRandomValues(new Uint8Array(12));
		const aes = await importKey(key, subtle);
		const out = await subtle.encrypt({ name: "AES-GCM", iv }, aes, bytes);
		const params = new Uint8Array(1 + iv.length);
		params[0] = iv.length;
		params.set(iv, 1);
		return { bytes: new Uint8Array(out), params };
	}
	throw new PngError(
		"UNSUPPORTED_PROTECTION",
		`Unsupported protection ${mode}`,
	);
}

async function unprotect(bytes, mode, key, params) {
	if (mode === "none") return bytes;
	if (mode === "xor") return xor(bytes, needKey(key));
	if (mode === "aes-gcm") {
		if (!params.length) {
			throw new PngError("DECRYPT_FAILED", "Missing AES-GCM parameters");
		}
		const n = params[0];
		const iv = params.subarray(1, 1 + n);
		if (iv.length !== n) {
			throw new PngError("DECRYPT_FAILED", "Truncated AES-GCM IV");
		}
		const subtle = needSubtle();
		const aes = await importKey(key, subtle);
		try {
			return new Uint8Array(
				await subtle.decrypt({ name: "AES-GCM", iv }, aes, bytes),
			);
		} catch {
			throw new PngError("DECRYPT_FAILED", "Failed to decrypt AES-GCM payload");
		}
	}
	throw new PngError(
		"UNSUPPORTED_PROTECTION",
		`Unsupported protection ${mode}`,
	);
}

async function compress(bytes, mode) {
	if (mode === "none") return bytes;
	if (mode === "deflate") return zdef(bytes);
	throw new PngError(
		"UNSUPPORTED_COMPRESSION",
		`Unsupported compression ${mode}`,
	);
}

async function decompress(bytes, mode) {
	if (mode === "none") return bytes;
	if (mode === "deflate") return zinf(bytes);
	throw new PngError(
		"UNSUPPORTED_COMPRESSION",
		`Unsupported compression ${mode}`,
	);
}

async function zdef(bytes) {
	if (typeof CompressionStream === "function") {
		return streamZip("deflate", bytes, CompressionStream);
	}
	return nodeZip(bytes, "deflateSync");
}

async function zinf(bytes) {
	if (typeof DecompressionStream === "function") {
		return streamZip("deflate", bytes, DecompressionStream);
	}
	return nodeZip(bytes, "inflateSync");
}

// -----------------------------------------------------------------------------
// Source and output adapters
// -----------------------------------------------------------------------------

async function streamZip(format, bytes, T) {
	const stream = new Blob([bytes]).stream().pipeThrough(new T(format));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function nodeZip(bytes, method) {
	try {
		const zlib = await import("node:zlib");
		return new Uint8Array(zlib[method](bytes));
	} catch {
		throw new PngError(
			"UNSUPPORTED_COMPRESSION",
			"Compression API is unavailable in this environment",
		);
	}
}

function xor(bytes, key) {
	if (!key.length) {
		throw new PngError("MISSING_KEY", "Protection key is required");
	}
	const out = new Uint8Array(bytes.length);
	for (let i = 0; i < bytes.length; i += 1) {
		out[i] = bytes[i] ^ key[i % key.length];
	}
	return out;
}

function needKey(key) {
	if (key == null) {
		throw new PngError("MISSING_KEY", "Protection key is required");
	}
	return toBytes(key);
}

async function importKey(key, subtle) {
	if (key == null) {
		throw new PngError("MISSING_KEY", "Protection key is required");
	}
	if (typeof CryptoKey !== "undefined" && key instanceof CryptoKey) {
		return key;
	}
	const bytes = toBytes(key);
	if (![16, 24, 32].includes(bytes.length)) {
		throw new PngError(
			"MISSING_KEY",
			"AES-GCM key must be 16, 24, or 32 bytes when provided as raw bytes or string",
		);
	}
	return subtle.importKey("raw", bytes, "AES-GCM", false, [
		"encrypt",
		"decrypt",
	]);
}

function needSubtle() {
	if (!globalThis.crypto?.subtle) {
		throw new PngError(
			"UNSUPPORTED_PROTECTION",
			"Web Crypto API is unavailable",
		);
	}
	return globalThis.crypto.subtle;
}

async function maybeReadBytes(v) {
	if (v instanceof Uint8Array || v instanceof ArrayBuffer) {
		return toBytes(v);
	}
	if (typeof Blob !== "undefined" && v instanceof Blob) {
		return new Uint8Array(await v.arrayBuffer());
	}
	if (typeof v === "string") {
		const res = await fetch(v);
		if (!res.ok) {
			throw new PngError("INVALID_SOURCE", `Failed to fetch ${v}`);
		}
		return new Uint8Array(await res.arrayBuffer());
	}
	return null;
}

async function toImageData(v) {
	if (typeof ImageData !== "undefined" && v instanceof ImageData) {
		return v;
	}
	if (
		typeof HTMLCanvasElement !== "undefined" &&
		v instanceof HTMLCanvasElement
	) {
		const ctx = v.getContext("2d");
		if (!ctx) {
			throw new PngError("INVALID_SOURCE", "Canvas 2D context is unavailable");
		}
		return ctx.getImageData(0, 0, v.width, v.height);
	}
	if (typeof document === "undefined") {
		throw new PngError(
			"INVALID_SOURCE",
			"Image pixel decoding requires browser canvas support",
		);
	}
	const { canvas, ctx, width, height } = canvasFor(v);
	try {
		ctx.drawImage(v, 0, 0, width, height);
		return ctx.getImageData(0, 0, width, height);
	} catch (error) {
		if (String(error).toLowerCase().includes("taint")) {
			throw new PngError(
				"TAINTED_CANVAS",
				"Canvas is tainted by cross-origin data",
			);
		}
		throw error;
	} finally {
		canvas.width = 0;
		canvas.height = 0;
	}
}

function canvasFor(v) {
	let width;
	let height;
	if (
		typeof HTMLImageElement !== "undefined" &&
		v instanceof HTMLImageElement
	) {
		if (!v.complete) {
			throw new PngError(
				"INVALID_SOURCE",
				"HTMLImageElement is not fully loaded",
			);
		}
		width = v.naturalWidth || v.width;
		height = v.naturalHeight || v.height;
	} else if (typeof ImageBitmap !== "undefined" && v instanceof ImageBitmap) {
		width = v.width;
		height = v.height;
	} else {
		throw new PngError("INVALID_SOURCE", "Unsupported image source type");
	}
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	if (!ctx) {
		throw new PngError("INVALID_SOURCE", "Canvas 2D context is unavailable");
	}
	return { canvas, ctx, width, height };
}

async function out(png, mode) {
	if (mode === "png-bytes") {
		return png;
	}
	const blob = new Blob([png], { type: "image/png" });
	if (mode === "blob") {
		return blob;
	}
	if (mode === "object-url") {
		return URL.createObjectURL(blob);
	}
	if (mode === "data-url") {
		return blobUrl(blob);
	}
	throw new PngError("INVALID_SOURCE", `Unsupported output format ${mode}`);
}

async function blobUrl(blob) {
	if (typeof FileReader === "undefined") {
		return `data:image/png;base64,${b64(new Uint8Array(await blob.arrayBuffer()))}`;
	}
	return new Promise((resolve, reject) => {
		const r = new FileReader();
		r.onerror = () => reject(r.error);
		r.onload = () => resolve(r.result);
		r.readAsDataURL(blob);
	});
}

function b64(bytes) {
	if (typeof btoa === "function") {
		let text = "";
		for (let i = 0; i < bytes.length; i += 1) {
			text += String.fromCharCode(bytes[i]);
		}
		return btoa(text);
	}
	return Buffer.from(bytes).toString("base64");
}

// -----------------------------------------------------------------------------
// Codec, metadata, and binary helpers
// -----------------------------------------------------------------------------

function pickCodec(v, codec) {
	if (codec) return codec;
	return isBytes(v) ? "bytes" : "json";
}

async function pickEmbed(mode, sourcePng) {
	if (mode === "auto") {
		return sourcePng ? "chunks" : "pixels";
	}
	return mode;
}

function isBytes(v) {
	return v instanceof Uint8Array || v instanceof ArrayBuffer;
}

function getCodec(name) {
	const codec = codecs[name];
	if (!codec) {
		throw new PngError("UNSUPPORTED_CODEC", `Unknown codec ${name}`);
	}
	return codec;
}

function isPngBytes(v) {
	const bytes = toBytes(v);
	if (bytes.length < PNG_SIGNATURE.length) {
		return false;
	}
	for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
		if (bytes[i] !== PNG_SIGNATURE[i]) {
			return false;
		}
	}
	return true;
}

function isImageLike(v) {
	return (
		(typeof ImageData !== "undefined" && v instanceof ImageData) ||
		(typeof HTMLCanvasElement !== "undefined" &&
			v instanceof HTMLCanvasElement) ||
		(typeof HTMLImageElement !== "undefined" &&
			v instanceof HTMLImageElement) ||
		(typeof ImageBitmap !== "undefined" && v instanceof ImageBitmap)
	);
}

function isCarrierSource(v) {
	return (
		isBytes(v) ||
		isImageLike(v) ||
		(typeof Blob !== "undefined" && v instanceof Blob) ||
		typeof v === "string"
	);
}

function flags(codec, compression, protection, embed) {
	let v = 0;
	if (codec === "json") v |= 1;
	else if (codec !== "bytes") v |= 2;
	v |= compFlag(compression) << 2;
	v |= protFlag(protection) << 4;
	v |= embedFlag(embed) << 6;
	return v;
}

function unflags(v, meta) {
	const codecBits = v & 0b11;
	const compBits = (v >> 2) & 0b11;
	const protBits = (v >> 4) & 0b11;
	const embedBits = (v >> 6) & 0b11;
	return {
		codec: codecBits === 0 ? "bytes" : codecBits === 1 ? "json" : meta?.codec,
		compression:
			compBits === 0
				? "none"
				: compBits === 1
					? "deflate"
					: bad(
							"UNSUPPORTED_COMPRESSION",
							`Unsupported compression flag ${compBits}`,
						),
		protection:
			protBits === 0
				? "none"
				: protBits === 1
					? "xor"
					: protBits === 2
						? "aes-gcm"
						: bad(
								"UNSUPPORTED_PROTECTION",
								`Unsupported protection flag ${protBits}`,
							),
		embed:
			embedBits === 0
				? "pixels"
				: embedBits === 1
					? "chunks"
					: bad("INVALID_SOURCE", `Unsupported embed flag ${embedBits}`),
	};
}

function compFlag(v) {
	if (v === "none") return 0;
	if (v === "deflate") return 1;
	throw new PngError("UNSUPPORTED_COMPRESSION", `Unsupported compression ${v}`);
}

function protFlag(v) {
	if (v === "none") return 0;
	if (v === "xor") return 1;
	if (v === "aes-gcm") return 2;
	throw new PngError("UNSUPPORTED_PROTECTION", `Unsupported protection ${v}`);
}

function embedFlag(v) {
	if (v === "pixels") return 0;
	if (v === "chunks" || v === "auto") return 1;
	throw new PngError("INVALID_SOURCE", `Unsupported embed mode ${v}`);
}

function normMeta(meta) {
	if (meta == null) {
		return {};
	}
	if (typeof meta !== "object" || Array.isArray(meta)) {
		throw new PngError("INVALID_METADATA", "Metadata must be an object");
	}
	return meta;
}

function jsonEnc(v) {
	try {
		return textEncoder.encode(JSON.stringify(v));
	} catch {
		throw new PngError("INVALID_METADATA", "Value is not JSON-serializable");
	}
}

function jsonDec(v) {
	try {
		return JSON.parse(textDecoder.decode(v));
	} catch {
		throw new PngError("INVALID_METADATA", "Failed to parse metadata JSON");
	}
}

function toBytes(v) {
	if (v instanceof Uint8Array) return v;
	if (v instanceof ArrayBuffer) return new Uint8Array(v);
	if (ArrayBuffer.isView(v))
		return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
	if (typeof v === "string") return textEncoder.encode(v);
	throw new TypeError(
		"Expected Uint8Array, ArrayBuffer, TypedArray, or string",
	);
}

async function toBytesAsync(v) {
	if (typeof Blob !== "undefined" && v instanceof Blob) {
		return new Uint8Array(await v.arrayBuffer());
	}
	return toBytes(v);
}

function join(parts) {
	const n = parts.reduce((sum, v) => sum + v.length, 0);
	const out = new Uint8Array(n);
	let i = 0;
	for (const v of parts) {
		out.set(v, i);
		i += v.length;
	}
	return out;
}

function writeU16(bytes, at, v) {
	bytes[at] = (v >>> 8) & 0xff;
	bytes[at + 1] = v & 0xff;
}

function writeU32(bytes, at, v) {
	bytes[at] = (v >>> 24) & 0xff;
	bytes[at + 1] = (v >>> 16) & 0xff;
	bytes[at + 2] = (v >>> 8) & 0xff;
	bytes[at + 3] = v & 0xff;
}

function readU16(bytes, at) {
	return (bytes[at] << 8) | bytes[at + 1];
}

function readU32(bytes, at) {
	return (
		bytes[at] * 0x1000000 +
		((bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3])
	);
}

function writeAscii(bytes, at, text) {
	for (let i = 0; i < text.length; i += 1) {
		bytes[at + i] = text.charCodeAt(i);
	}
}

function readAscii(bytes, at, n) {
	let out = "";
	for (let i = 0; i < n; i += 1) {
		out += String.fromCharCode(bytes[at + i]);
	}
	return out;
}

function rand() {
	if (globalThis.crypto?.getRandomValues) {
		const v = new Uint8Array(1);
		globalThis.crypto.getRandomValues(v);
		return v[0];
	}
	return Math.floor(Math.random() * 256);
}

function find(bytes, needle) {
	outer: for (let i = 0; i <= bytes.length - needle.length; i += 1) {
		for (let j = 0; j < needle.length; j += 1) {
			if (bytes[i + j] !== needle[j]) {
				continue outer;
			}
		}
		return i;
	}
	return -1;
}

function solidPng(width, height, rgba) {
	return png(width, height, new Uint8Array(rgba));
}

function bad(code, message) {
	throw new PngError(code, message);
}

const CRC = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i += 1) {
		let c = i;
		for (let j = 0; j < 8; j += 1) {
			c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	return table;
})();

function crc32(bytes) {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.length; i += 1) {
		crc = CRC[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

async function pngpack(dataOrImage, image, options) {
	if (options !== undefined) {
		return encode(dataOrImage, { ...(options ?? {}), sourcePng: image });
	}
	if (image !== undefined && isCarrierSource(image)) {
		return encode(dataOrImage, { ...(options ?? {}), sourcePng: image });
	}
	if (isImageLike(dataOrImage)) {
		return decode(dataOrImage, image ?? {});
	}
	if (isBytes(dataOrImage) && isPngBytes(dataOrImage)) {
		return decode(dataOrImage, image ?? {});
	}
	return encode(dataOrImage, image ?? {});
}

png.encode = png;
png.decode = unpng;

const chunks = { encode: chunk, decode: unchunk };
const pixels = { encode: pixel, decode: unpixel };

Object.assign(pngpack, {
	PngError,
	codec,
	encode,
	decode,
	pack,
	unpack,
	chunk,
	unchunk,
	pixel,
	unpixel,
	png,
	unpng,
	chunks,
	pixels,
});

export {
	PngError,
	codec,
	encode,
	decode,
	pack,
	unpack,
	chunk,
	unchunk,
	pixel,
	unpixel,
	png,
	unpng,
};

export default pngpack;
