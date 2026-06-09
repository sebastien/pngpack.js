
```
                         _
 ___ ___ ___ ___ ___ ___| |_
| . |   | . | . | .'|  _| '_|
|  _|_|_|_  |  _|__,|___|_,_|
|_|     |___|_|
```

*pngpack.js* is single-file library that works on the client and server to
encode data (JSON & msgpack) into a PNG, achieving both compression and
obfuscation, ideal for making it a bit harder for people to leak data out
of web applications, or to embed data in images.

In short, it allows you to seamlessly wrap and conceal bytes, JSON, and custom
metadata directly inside standard PNG files―either embedded invisibly within
custom chunk metadata (`chunks`) or visually packed within the image's pixel
channels (`pixels`).

With support for custom registry-based codecs, compression (deflate), and data
protection (XOR, AES-GCM), *pngpack.js* is completely dependency-free and
designed to run uniformly in modern browsers, Node.js, and Bun.

You can learn more about each component:

- **pngpack.js**: Core codec & PNG processing library ― [API](#api)
- **pngpack CLI**: Command-line interface for encoding & decoding payloads ― [CLI Usage](#cli-usage)

## In a nutshell

```html
<!DOCTYPE html>
<html><body>
<div id="app"></div>

<script type="importmap">
{
  "imports": {
    "pngpack": "./src/js/pngpack.js"
  }
}
</script>

<script type="module">
import pngpack from "pngpack"

// Encode any JSON payload with AES-GCM encryption
const payload = { message: "Hello, hidden world!" }
const key = new Uint8Array(32); // Use a cryptographically secure key in production
crypto.getRandomValues(key);

const pngBytes = await pngpack.encode(payload, {
  codec: "json",
  compression: "deflate",
  protection: "aes-gcm",
  key: key
})

// Decode the payload back
const decoded = await pngpack.decode(pngBytes, { key })
console.log(decoded.value) // { message: "Hello, hidden world!" }
console.log(decoded.metadata) // Includes codec, compression, embed mode, etc.
</script>

</body></html>
```

### CDN usage (jsDelivr)

```html
<script type="importmap">
{
  "imports": {
    "pngpack": "https://cdn.jsdelivr.net/gh/sebastien/pngpack.js@v0.0.1/src/js/pngpack.js"
  }
}
</script>

<script type="module">
import pngpack from "pngpack"
</script>
```

### API

- `encode(input, options?)`: High-level encoding. Serializes input to PNG bytes.
- `decode(source, options?)`: High-level decoding. Extracts payload from carrier PNG bytes, paths, or elements.
- `pack(payload, options?)`: Raw container compilation (compression, encryption, header injection).
- `unpack(container, options?)`: Raw container decompression and decryption.
- `embedChunks(container, png, options?)`: Inserts packed container into standard PNG chunks (`pnGD`).
- `extractChunks(png)`: Extracts container from custom PNG chunks.
- `embedPixels(container, options?)`: Encodes packed container directly into image pixel RGBA channels.
- `extractPixels(source)`: Extracts packed container from image pixel data.
- `addCodec(codec)`: Registers a custom serializer/deserializer.
- `makePng(width, height, rgba)`: Synthesizes standard PNG bytes from raw pixel data.
- `readPng(png)`: Deconstructs standard PNG bytes into dimensions and pixel data.

### CLI Usage

`pngpack` comes with a command-line interface to encode and decode payloads.

#### Pixel Embedding (Default)
When encoding without a source image, `pngpack` synthesizes a new PNG and encodes the payload directly inside the image's RGB/RGBA pixel channels:

```bash
# Encode file into a newly synthesized PNG with deflate compression and AES-GCM encryption
pngpack encode input.txt carrier.png \
  --codec bytes \
  --compression deflate \
  --protection aes-gcm \
  --key "my-secure-32-byte-aes-gcm-key-!!!" \
  --metadata '{"author": "sebastien"}'

# Decode payload from the encrypted PNG carrier
pngpack decode carrier.png output.txt \
  --key "my-secure-32-byte-aes-gcm-key-!!!"
```

#### Chunk Embedding (Into an existing PNG)
If you want to inject a payload invisibly into an existing source PNG using custom chunks:

```bash
# Embed countries.json into an existing kitten.png using custom chunks and output countries-embedded.png
pngpack encode countries.json countries-embedded.png \
  --source-png kitten.png \
  --embed chunks

# Decode payload from the chunk-embedded PNG
pngpack decode countries-embedded.png countries-decoded.json
```

# Features

- *Multiple Embedding Modes*: Choose between invisible `chunks` metadata and `pixels` channel carrier embedding.
- *Fine-grained Security*: Encrypt payloads using simple `xor` or standard web-crypto `aes-gcm`.
- *Built-in Compression*: Automatically deflate payloads to minimize footprint inside the image.
- *Custom Codecs*: Easily extend with custom codec serializers.
- *Zero Dependencies*: Lightweight codebase with zero external runtime dependencies.
- *Universal Runtime*: Works out-of-the-box in modern browsers, Node.js, and Bun.
