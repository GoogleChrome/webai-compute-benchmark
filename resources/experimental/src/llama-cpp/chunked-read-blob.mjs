// Copyright 2026 Google LLC
//
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file or at
// https://developers.google.com/open-source/licenses/bsd

// WebKit's NetworkResourceLoader caps deferred buffers while waiting for
// ContinueDidReceiveResponse at 100 MB (and 1,024 deferred messages). Reading
// a large Blob in a single arrayBuffer() call (such as Gemma 3's ~170 MiB
// token_embd.weight tensor in wllama's JSPI fs.read_req handler) or streaming
// the full ~290 MiB model via Blob.stream() (in wllama's non-JSPI fileWrite
// fallback) aborts the internal blob: load with NotReadableError. Reading in
// chunks well below both limits avoids tripping the safeguard.
export const MAX_BLOB_READ_BYTES = 8 * 1024 * 1024;

/**
 * Blob wrapper that splits large `arrayBuffer()`, `bytes()`, `text()`, and
 * `stream()` reads into sequential `Blob.slice()` reads of at most `chunkSize`
 * bytes.
 *
 * `@wllama/wllama` keeps the input blob on the main thread and only accesses
 * `.size`, `.slice()`, `.arrayBuffer()` (JSPI async-read path), and `.stream()`
 * (non-JSPI fallback path), so this wrapper is a drop-in replacement for a raw
 * `Blob` in `wllama.loadModel([blob])`.
 *
 * Known differences from a native `Blob`:
 * - Not `instanceof Blob`, not structured-cloneable via `postMessage()`, and
 *   cannot be passed to APIs expecting a native `Blob` (e.g. `new Response()`
 *   or `URL.createObjectURL()`).
 * - Wrapping a `File` does not preserve `File`-specific properties such as
 *   `.name` or `.lastModified`.
 * - `stream()` returns a default `ReadableStream` rather than a readable byte
 *   stream (`type: "bytes"`), so BYOB readers are not supported.
 */
export class ChunkedReadBlob {
    #blob;
    #chunkSize;

    /**
     * @param {Blob} blob
     * @param {number} [chunkSize=MAX_BLOB_READ_BYTES]
     */
    constructor(blob, chunkSize = MAX_BLOB_READ_BYTES) {
        if (!blob || !Number.isSafeInteger(blob.size) || blob.size < 0 || typeof blob.slice !== "function" || typeof blob.arrayBuffer !== "function") {
            throw new TypeError("blob must be a Blob-like object with a non-negative size, slice(), and arrayBuffer()");
        }
        if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) {
            throw new RangeError(`chunkSize must be a positive safe integer, got ${chunkSize}`);
        }
        this.#blob = blob instanceof ChunkedReadBlob ? blob.#blob : blob;
        this.#chunkSize = chunkSize;
    }

    get size() {
        return this.#blob.size;
    }

    get type() {
        return this.#blob.type;
    }

    slice(start, end, contentType) {
        return new ChunkedReadBlob(this.#blob.slice(start, end, contentType), this.#chunkSize);
    }

    async #readChunk(offset, end, totalSize) {
        const expectedLength = end - offset;
        const source = offset === 0 && end === totalSize ? this.#blob : this.#blob.slice(offset, end);
        const buffer = await source.arrayBuffer();
        if (buffer.byteLength !== expectedLength) {
            throw new Error(`Unexpected blob read size at offset ${offset}: expected ${expectedLength} bytes, got ${buffer.byteLength}`);
        }
        return buffer;
    }

    async arrayBuffer() {
        const totalSize = this.#blob.size;
        if (totalSize <= this.#chunkSize) {
            return this.#readChunk(0, totalSize, totalSize);
        }
        const combined = new Uint8Array(totalSize);
        for (let offset = 0; offset < totalSize; offset += this.#chunkSize) {
            const end = Math.min(offset + this.#chunkSize, totalSize);
            const part = await this.#readChunk(offset, end, totalSize);
            combined.set(new Uint8Array(part), offset);
        }
        return combined.buffer;
    }

    async bytes() {
        return new Uint8Array(await this.arrayBuffer());
    }

    async text() {
        return new TextDecoder().decode(await this.arrayBuffer());
    }

    stream() {
        const totalSize = this.#blob.size;
        const chunkSize = this.#chunkSize;
        let offset = 0;
        let cancelled = false;
        return new ReadableStream({
            pull: async (controller) => {
                if (offset >= totalSize) {
                    controller.close();
                    return;
                }
                const end = Math.min(offset + chunkSize, totalSize);
                const buffer = await this.#readChunk(offset, end, totalSize);
                if (cancelled) {
                    return;
                }
                offset = end;
                controller.enqueue(new Uint8Array(buffer));
                if (offset >= totalSize) {
                    controller.close();
                }
            },
            cancel() {
                cancelled = true;
            },
        });
    }
}
