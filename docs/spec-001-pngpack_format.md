# PNG Payload Encoding Spec

## Overview

This project defines a browser-first JavaScript library for embedding structured payloads inside PNG images and recovering them later.

The primary pipeline is:

```text
Object
-> codec encode
-> optional compress
-> optional encrypt or obfuscate
-> pack container
-> embed in PNG
-> extract from PNG
-> unpack container
-> optional decrypt or deobfuscate
-> optional decompress
-> codec decode
-> Object
```

The system supports two PNG carrier modes:

- `pixels`: payload bytes are stored in image pixel data
- `chunks`: payload bytes are stored in repeated custom PNG chunks

This library is intended for transport, concealment, and embedding. It is not a steganographic or forensic-resistance system.

## Goals

- Run in modern browsers.
- Encode arbitrary binary payloads into valid PNG images.
- Support object payloads through pluggable codecs.
- Include compression in v1.
- Make encryption and obfuscation optional.
- Support structured metadata.
- Support decoding from already loaded browser image sources such as `HTMLImageElement`.
- Support both generated PNGs and existing PNG files.
- Keep the format versioned and extensible.

## Non-Goals

- Perfect steganographic secrecy.
- Surviving lossy transcodes or image resizing.
- Guaranteeing confidentiality without encryption.
- Depending on PNG text chunks for correct decode.

## Terminology

- `payload`: application bytes to store.
- `metadata`: plaintext structured side information.
- `codec`: object serialization layer such as JSON or MessagePack.
- `compression`: pre-embedding compression of payload bytes.
- `protection`: optional encryption or obfuscation layer.
- `container`: the packed binary format stored in PNG.
- `carrier`: the PNG image that carries the container.

## High-Level Architecture

The format is split into two layers:

1. A carrier-independent packed container format.
2. One of two PNG embedding strategies.

This separation keeps the payload pipeline stable while allowing different PNG storage mechanisms.

## Embedding Modes

### Pixel Embedding

In `pixels` mode, container bytes are embedded in decoded image pixels.

Characteristics:

- works with `HTMLImageElement`, `ImageBitmap`, `ImageData`, and canvas
- can be generated entirely in-browser
- may produce noisy or random-looking carrier images
- survives workflows where only decoded pixels are available

Recommended v1 mapping:

- RGB channels carry payload bytes
- alpha is fixed to `255`
- default capacity is `3 * width * height` bytes

### Chunk Embedding

In `chunks` mode, container bytes are embedded in repeated custom ancillary PNG chunks.

Characteristics:

- carrier image can remain visually normal
- payload is hidden from pixel inspection
- requires access to raw PNG bytes for extraction
- is appropriate when preserving an existing image appearance matters

Recommended v1 chunk type:

- `pnGD`

`pnGD` is an ancillary chunk and carries opaque container bytes.

### Mode Selection

The encoder must support:

- `embed: "pixels"`
- `embed: "chunks"`
- `embed: "auto"`

Recommended `auto` behavior:

- if a source PNG is provided and preserving appearance is preferred, use `chunks`
- otherwise generate a synthetic carrier and use `pixels`

Decoder behavior:

- when raw PNG bytes are available, attempt chunk extraction first, then pixel extraction if needed
- when only decoded browser image sources are available, only pixel extraction is possible

## Codec Model

Codecs are pluggable.

Built-in v1 codecs:

- `bytes`
- `json`

MessagePack support should be supplied through codec registration rather than built into the core format.

Suggested codec interface:

```ts
interface PayloadCodec<T = unknown> {
  name: string;
  encode(value: T): Uint8Array | Promise<Uint8Array>;
  decode(bytes: Uint8Array): T | Promise<T>;
}
```

Suggested registration API:

```ts
declare function addCodec(codec: PayloadCodec): void;
```

## Transform Pipeline

The transform order in v1 is fixed:

```text
codec encode
-> compress
-> protect
-> pack container
-> embed
```

Decode order:

```text
extract
-> unpack container
-> unprotect
-> decompress
-> codec decode
```

Rationale:

- compression is more effective before encryption
- container metadata and versioning stay readable
- the payload pipeline stays carrier-independent

## Compression

Compression is part of v1 and is optional per payload.

Supported v1 modes:

- `none`
- `deflate`

Compression applies to the payload bytes before protection.

### PNG Compression Efficiency

The implementation should take advantage of PNG's own DEFLATE compression to keep the carrier efficient.

Requirements:

- generated PNGs should use normal PNG IDAT compression rather than storing effectively uncompressed image data
- pixel embedding should avoid sabotaging PNG compression more than necessary
- chunk embedding should preserve normal PNG compression behavior of the visible image

Design implications:

- `chunks` mode is the most efficient way to keep a normal-looking image and preserve image compressibility
- `pixels` mode with random-looking encrypted data will naturally compress poorly at the image level, so pre-compression of the payload is required
- if `pixels` mode is used without encryption, the implementation may optionally choose layouts that improve PNG compression, as long as decode remains deterministic

Practical guidance:

- always support payload `deflate` before embedding
- when generating synthetic pixel carriers, prefer straightforward scanline layouts first and optimize later
- do not depend on PNG compression alone as the payload compression step

## Protection Modes

Protection is optional.

Supported v1 modes:

- `none`
- `xor`
- `aes-gcm`

### `none`

No protection is applied.

### `xor`

Repeating-key XOR is supported for lightweight obfuscation only.

Requirements:

- key must be non-empty
- decode must require the same key
- documentation must explicitly describe XOR as insecure

### `aes-gcm`

AES-GCM is the preferred secure mode.

Requirements:

- use the Web Crypto API in browsers
- use a random IV per payload
- authentication failure must reject decode

Metadata remains plaintext in v1, even when payload protection is enabled.

## Metadata

Metadata is supported in v1.

Properties:

- plaintext
- UTF-8 JSON encoded inside the packed container
- optional
- decodable without parsing the application payload

Suggested metadata fields:

```json
{
  "name": "optional logical payload name",
  "mimeType": "application/json",
  "createdAt": "2026-06-09T00:00:00.000Z",
  "codec": "json",
  "compression": "deflate",
  "protection": "aes-gcm",
  "embed": "pixels",
  "app": "optional producer id",
  "custom": {}
}
```

## Mirrored PNG Text Metadata

For chunk mode and optionally for generated PNGs, a safe subset of metadata should also be mirrored into PNG text chunks for inspection and tooling.

Use `iTXt` in v1.

Recommended keys:

- `pngd.meta`: JSON string with safe metadata subset
- `pngd.codec`: codec name
- `pngd.compression`: compression mode
- `pngd.protection`: protection mode
- `pngd.embed`: `pixels` or `chunks`
- `pngd.version`: `1`

Rules:

- mirrored text metadata is optional
- mirrored text metadata is never required for decode
- mirrored text metadata is non-authoritative
- the packed container metadata is the source of truth if values differ
- sensitive metadata should not be mirrored unless explicitly requested

## Container Format

All multibyte integers are big-endian.

### Fixed Header

| Field | Size | Notes |
|---|---:|---|
| Magic | 4 bytes | ASCII `PNGD` |
| Version | 1 byte | initial value `1` |
| Flags | 1 byte | codec, compression, protection, and embed bits |
| Header Length | 2 bytes | total header length including metadata and parameter blocks |
| Metadata Length | 4 bytes | metadata byte length |
| Payload Length | 4 bytes | transformed payload byte length |
| Original Length | 4 bytes | payload length before compression and protection |
| Reserved | 4 bytes | set to `0` |

Total fixed header size: 24 bytes.

### Flags

Suggested initial bit allocation:

- bits `0-1`: built-in codec discriminator
  - `0`: bytes
  - `1`: json
  - `2`: external or registered codec, full name in metadata
- bits `2-3`: compression
  - `0`: none
  - `1`: deflate
- bits `4-5`: protection
  - `0`: none
  - `1`: xor
  - `2`: aes-gcm
- bits `6-7`: preferred embed mode hint
  - `0`: pixels
  - `1`: chunks

### Container Body

The logical container layout is:

```text
[fixed header][metadata bytes][protection params][payload bytes]
```

Notes:

- `metadata bytes` are UTF-8 JSON
- `protection params` may be empty
- for AES-GCM, `protection params` should include the IV unless the implementation stores it inside metadata
- decoders must use header lengths rather than assuming fixed optional block sizes

## PNG Chunk Format

### Binary Payload Chunks

Chunk mode uses repeated `pnGD` chunks.

Rules:

1. `pnGD` is an ancillary chunk carrying opaque packed container bytes.
2. Multiple `pnGD` chunks are allowed.
3. The logical container is the bytewise concatenation of all `pnGD` chunk payloads in encounter order.
4. If no `pnGD` chunks are present, chunk-mode decode fails with `PAYLOAD_NOT_FOUND`.
5. If the concatenated bytes do not form a valid container, decode fails with `BAD_MAGIC`, `UNSUPPORTED_VERSION`, or `TRUNCATED_CONTAINER`.
6. Writers should place `pnGD` chunks before `IEND`.
7. Writers may emit one chunk or split across many chunks.
8. Writers may emit `iTXt` metadata chunks alongside `pnGD`.

### Existing PNG Preservation

When a caller supplies an existing PNG byte stream for chunk embedding:

- existing visible image data should remain unchanged where possible
- existing critical chunks must remain valid and ordered correctly
- ancillary chunk insertion must not break PNG validity

## Pixel Carrier Rules

### Generated PNGs

When generating a pixel carrier from scratch:

- dimensions are computed automatically unless explicitly provided
- the output may intentionally look noisy or random
- unused trailing pixel capacity may be filled with random bytes or zeros

Suggested dimension calculation:

```text
requiredPixels = ceil(containerLength / 3)
width = ceil(sqrt(requiredPixels))
height = ceil(requiredPixels / width)
```

### Decoding from Browser Image Sources

When decoding from an already loaded image source:

1. draw the source to a canvas
2. read `ImageData`
3. extract RGB bytes in scan order
4. parse the container

Implications:

- pixel-mode decode works from `HTMLImageElement`, `ImageBitmap`, `ImageData`, and `HTMLCanvasElement`
- chunk-mode decode is not possible from decoded image sources alone because PNG chunks are not exposed there

## Browser Source Support

Decoder input should support:

- `Uint8Array`
- `ArrayBuffer`
- `Blob`
- `File`
- URL string
- `HTMLImageElement`
- `ImageBitmap`
- `ImageData`
- `HTMLCanvasElement`

Behavior:

- raw PNG bytes allow chunk and pixel extraction
- decoded image sources allow pixel extraction only
- cross-origin image decoding through canvas requires CORS-safe loading

## Public API

```ts
type EmbedMode = "pixels" | "chunks" | "auto";
type CompressionMode = "none" | "deflate";
type ProtectionMode = "none" | "xor" | "aes-gcm";

interface EncodeOptions {
  codec?: string;
  compression?: CompressionMode;
  protection?: ProtectionMode;
  key?: string | Uint8Array | CryptoKey;
  metadata?: Record<string, unknown>;
  embed?: EmbedMode;
  sourcePng?: Uint8Array | ArrayBuffer | Blob;
  width?: number;
  height?: number;
  output?: "png-bytes" | "blob" | "data-url" | "object-url" | "image-data";
}

interface DecodeOptions {
  key?: string | Uint8Array | CryptoKey;
  codec?: string;
}

interface DecodedResult<T = unknown> {
  value: T | Uint8Array;
  metadata: Record<string, unknown> | null;
  codec: string;
  compression: CompressionMode;
  protection: ProtectionMode;
  embed: EmbedMode;
  payloadBytes: Uint8Array;
}

declare function addCodec(codec: PayloadCodec): void;

declare function encode(
  input: unknown | Uint8Array,
  options?: EncodeOptions,
): Promise<Uint8Array | Blob | string | ImageData>;

declare function decode<T = unknown>(
  source:
    | Uint8Array
    | ArrayBuffer
    | Blob
    | File
    | string
    | HTMLImageElement
    | ImageBitmap
    | ImageData
    | HTMLCanvasElement,
  options?: DecodeOptions,
): Promise<DecodedResult<T>>;
```

## Lower-Level APIs

```ts
declare function pack(
  payload: Uint8Array,
  options?: {
    codec?: string;
    compression?: CompressionMode;
    protection?: ProtectionMode;
    key?: string | Uint8Array | CryptoKey;
    metadata?: Record<string, unknown>;
    embed?: EmbedMode;
  },
): Promise<Uint8Array>;

declare function unpack(
  container: Uint8Array,
  options?: { key?: string | Uint8Array | CryptoKey },
): Promise<DecodedResult>;

declare function embedPixels(
  container: Uint8Array,
  options?: { width?: number; height?: number },
): Promise<Uint8Array | ImageData | Blob>;

declare function extractPixels(
  source: HTMLImageElement | ImageBitmap | ImageData | HTMLCanvasElement,
): Promise<Uint8Array>;

declare function embedChunks(
  container: Uint8Array,
  png?: Uint8Array,
): Promise<Uint8Array>;

declare function extractChunks(
  png: Uint8Array,
): Promise<Uint8Array>;
```

## `pnglib.js` Relevance

The existing `pnglib.js` file is relevant for generated PNG output in pixel mode because it already writes PNG structure and pixel bytes.

Implementation implications:

- it is suitable as a basis for synthetic carrier generation
- it aligns with noisy or random pixel carriers
- it is not sufficient by itself for raw PNG chunk parsing or chunk insertion
- chunk mode will require explicit PNG chunk read and write utilities
- the current `pnglib.js` implementation appears oriented around simple valid output rather than strong IDAT compression efficiency, so v1 may need to extend or replace it for optimal PNG size

## Errors

The implementation should distinguish at least the following failures:

- `INVALID_SOURCE`
- `INVALID_PNG`
- `TAINTED_CANVAS`
- `PAYLOAD_NOT_FOUND`
- `BAD_MAGIC`
- `UNSUPPORTED_VERSION`
- `TRUNCATED_CONTAINER`
- `INVALID_METADATA`
- `UNSUPPORTED_CODEC`
- `UNSUPPORTED_COMPRESSION`
- `UNSUPPORTED_PROTECTION`
- `MISSING_KEY`
- `DECRYPT_FAILED`
- `DECODE_FAILED`
- `INSUFFICIENT_CAPACITY`

Suggested shape:

```ts
interface PngError extends Error {
  code:
    | "INVALID_SOURCE"
    | "INVALID_PNG"
    | "TAINTED_CANVAS"
    | "PAYLOAD_NOT_FOUND"
    | "BAD_MAGIC"
    | "UNSUPPORTED_VERSION"
    | "TRUNCATED_CONTAINER"
    | "INVALID_METADATA"
    | "UNSUPPORTED_CODEC"
    | "UNSUPPORTED_COMPRESSION"
    | "UNSUPPORTED_PROTECTION"
    | "MISSING_KEY"
    | "DECRYPT_FAILED"
    | "DECODE_FAILED"
    | "INSUFFICIENT_CAPACITY";
}
```

## Security Notes

- XOR is obfuscation, not encryption.
- Plaintext metadata leaks information.
- Chunk embedding hides payload from pixel inspection but not binary inspection.
- Pixel embedding survives decoded-image workflows better than chunk embedding.
- Compression must happen before encryption for both efficiency and determinism.

## Test Plan

### Unit Tests

- JSON round-trip
- raw bytes round-trip
- pluggable codec round-trip
- deflate round-trip
- XOR round-trip
- AES-GCM round-trip
- metadata round-trip
- fixed header parsing
- repeated `pnGD` chunk concatenation
- invalid magic rejection
- wrong key rejection
- truncated payload rejection

### Browser-Focused Tests

- decode from `ImageData`
- decode from `HTMLImageElement`
- decode from `Blob`
- decode from data URL
- decode from already loaded image element
- CORS-tainted image failure path

### Embedding Tests

- pixel embed/decode round-trip
- chunk embed/decode round-trip
- chunk mode preserving visible image content
- pixel mode capacity estimation
- chunk mode with mirrored `iTXt` metadata

### Compression Tests

- payload `deflate` reduces representative structured inputs
- generated PNG output remains valid under normal PNG decoding
- chunk mode preserves existing image PNG compression behavior

## v1 Scope

v1 should include:

- browser-first implementation
- built-in `json` and `bytes` codecs
- pluggable external codecs such as MessagePack
- payload compression with `none` and `deflate`
- optional protection modes `none`, `xor`, and `aes-gcm`
- plaintext container metadata
- optional mirrored `iTXt` metadata
- pixel embedding
- repeated `pnGD` chunk embedding
- support for decoding from already loaded browser images for pixel mode

## Recommended Implementation Order

1. Define and test the container format independently of PNG.
2. Implement codec registration and the transform pipeline.
3. Implement compression and protection primitives.
4. Implement raw PNG chunk parsing and repeated `pnGD` insertion and extraction.
5. Implement pixel carrier generation and extraction.
6. Add browser adapters for URLs, `Blob`, `HTMLImageElement`, and `ImageData`.
7. Verify PNG compression efficiency and correctness for generated outputs.
