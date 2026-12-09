// Copyright 2026 Google LLC
//
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file or at
// https://developers.google.com/open-source/licenses/bsd

import { ChunkedReadBlob, MAX_BLOB_READ_BYTES } from "../../resources/experimental/src/llama-cpp/chunked-read-blob.mjs";

async function expectRejection(promise, pattern) {
    let caught = null;
    try {
        await promise;
    } catch (error) {
        caught = error;
    }
    expect(caught).to.be.an(Error);
    if (pattern) {
        expect(caught.message).to.match(pattern);
    }
}

async function readAllChunks(stream) {
    const reader = stream.getReader();
    const chunks = [];
    while (true) {
        const { done, value } = await reader.read();
        if (done) {
            break;
        }
        chunks.push(value);
    }
    return chunks;
}

function concatUint8Arrays(chunks) {
    const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return out;
}

function makeSequenceBytes(length) {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
        bytes[i] = i & 0xff;
    }
    return bytes;
}

function createSpyBlob(bytes, type = "application/octet-stream") {
    const backing = new Blob([bytes], { type });
    const sliceRanges = [];
    const readSizes = [];

    function wrap(blob) {
        return {
            get size() {
                return blob.size;
            },
            get type() {
                return blob.type;
            },
            slice(start, end, contentType) {
                sliceRanges.push([start, end]);
                return wrap(blob.slice(start, end, contentType));
            },
            async arrayBuffer() {
                const buf = await blob.arrayBuffer();
                readSizes.push(buf.byteLength);
                return buf;
            },
        };
    }

    return { blob: wrap(backing), sliceRanges, readSizes };
}

describe("ChunkedReadBlob", () => {
    describe("constructor", () => {
        it("should default to MAX_BLOB_READ_BYTES", () => {
            expect(MAX_BLOB_READ_BYTES).to.equal(8 * 1024 * 1024);
            const wrapped = new ChunkedReadBlob(new Blob(["abc"], { type: "text/plain" }));
            expect(wrapped.size).to.equal(3);
            expect(wrapped.type).to.equal("text/plain");
        });

        it("should reject invalid blob arguments", () => {
            const invalidBlobs = [
                null,
                undefined,
                {},
                { size: -1, slice() {}, arrayBuffer() {} },
                { size: 1.5, slice() {}, arrayBuffer() {} },
                { size: Number.NaN, slice() {}, arrayBuffer() {} },
                { size: Number.MAX_SAFE_INTEGER + 1, slice() {}, arrayBuffer() {} },
                { size: 4, arrayBuffer() {} },
                { size: 4, slice() {} },
            ];
            for (const candidate of invalidBlobs) {
                expect(() => new ChunkedReadBlob(candidate)).to.throwError((error) => {
                    expect(error).to.be.a(TypeError);
                });
            }
        });

        it("should reject invalid chunkSize values", () => {
            const blob = new Blob(["abc"]);
            const invalidSizes = [0, -4, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, "8"];
            for (const chunkSize of invalidSizes) {
                expect(() => new ChunkedReadBlob(blob, chunkSize)).to.throwError((error) => {
                    expect(error).to.be.a(RangeError);
                });
            }
        });

        it("should unwrap an existing ChunkedReadBlob instead of double-wrapping", async () => {
            const bytes = makeSequenceBytes(10);
            const { blob, sliceRanges } = createSpyBlob(bytes);
            const inner = new ChunkedReadBlob(blob, 3);
            const outer = new ChunkedReadBlob(inner, 4);

            const result = new Uint8Array(await outer.arrayBuffer());
            expect(Array.from(result)).to.eql(Array.from(bytes));
            expect(sliceRanges).to.eql([
                [0, 4],
                [4, 8],
                [8, 10],
            ]);
        });
    });

    describe("slice", () => {
        it("should preserve chunkSize and support chained slices, negative indices, and contentType", async () => {
            const bytes = makeSequenceBytes(20);
            const { blob, readSizes } = createSpyBlob(bytes);
            const wrapped = new ChunkedReadBlob(blob, 3);

            const first = wrapped.slice(2, 14, "application/x-test");
            expect(first).to.be.a(ChunkedReadBlob);
            expect(first.size).to.equal(12);
            expect(first.type).to.equal("application/x-test");

            const second = first.slice(-7);
            expect(second.size).to.equal(7);
            const result = new Uint8Array(await second.arrayBuffer());
            expect(Array.from(result)).to.eql(Array.from(bytes.slice(7, 14)));
            expect(readSizes).to.eql([3, 3, 1]);
        });
    });

    describe("arrayBuffer, bytes, and text", () => {
        it("should read empty blobs cleanly", async () => {
            const { blob, sliceRanges } = createSpyBlob(new Uint8Array(0));
            const wrapped = new ChunkedReadBlob(blob, 4);

            const buffer = await wrapped.arrayBuffer();
            expect(buffer.byteLength).to.equal(0);
            expect(sliceRanges).to.eql([]);
            expect((await wrapped.bytes()).byteLength).to.equal(0);
            expect(await wrapped.text()).to.equal("");
        });

        it("should avoid slicing when size <= chunkSize", async () => {
            const bytes = makeSequenceBytes(8);
            const { blob, sliceRanges, readSizes } = createSpyBlob(bytes);
            const wrapped = new ChunkedReadBlob(blob, 8);

            const result = new Uint8Array(await wrapped.arrayBuffer());
            expect(Array.from(result)).to.eql(Array.from(bytes));
            expect(sliceRanges).to.eql([]);
            expect(readSizes).to.eql([8]);
        });

        it("should split multi-chunk reads for both exact and partial final chunks", async () => {
            for (const length of [12, 14]) {
                const bytes = makeSequenceBytes(length);
                const { blob, readSizes } = createSpyBlob(bytes);
                const wrapped = new ChunkedReadBlob(blob, 4);

                const result = await wrapped.bytes();
                expect(Array.from(result)).to.eql(Array.from(bytes));
                expect(readSizes.every((size) => size <= 4)).to.be(true);
            }
        });

        it("should decode UTF-8 text and strip leading BOM", async () => {
            const payload = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("hello chunked world")]);
            const wrapped = new ChunkedReadBlob(new Blob([payload]), 5);
            expect(await wrapped.text()).to.equal("hello chunked world");
        });

        it("should reject short and oversized reads on both single-chunk and multi-chunk paths", async () => {
            const shortSingle = {
                size: 8,
                type: "",
                slice() {
                    return this;
                },
                async arrayBuffer() {
                    return new Uint8Array(5).buffer;
                },
            };
            await expectRejection(new ChunkedReadBlob(shortSingle, 16).arrayBuffer(), /Unexpected blob read size at offset 0: expected 8 bytes, got 5/);

            const oversizedSingle = {
                size: 4,
                type: "",
                slice() {
                    return this;
                },
                async arrayBuffer() {
                    return new Uint8Array(6).buffer;
                },
            };
            await expectRejection(new ChunkedReadBlob(oversizedSingle, 16).arrayBuffer(), /Unexpected blob read size at offset 0: expected 4 bytes, got 6/);

            const shortSecondChunk = {
                size: 10,
                type: "",
                slice(start, end) {
                    const length = start === 0 ? end - start : 2;
                    return {
                        size: length,
                        type: "",
                        slice() {
                            return this;
                        },
                        async arrayBuffer() {
                            return new Uint8Array(length).buffer;
                        },
                    };
                },
                async arrayBuffer() {
                    return new Uint8Array(10).buffer;
                },
            };
            await expectRejection(new ChunkedReadBlob(shortSecondChunk, 4).arrayBuffer(), /Unexpected blob read size at offset 4: expected 4 bytes, got 2/);
        });
    });

    describe("stream", () => {
        it("should close immediately for empty blobs without reading", async () => {
            const { blob, sliceRanges, readSizes } = createSpyBlob(new Uint8Array(0));
            const wrapped = new ChunkedReadBlob(blob, 4);

            const chunks = await readAllChunks(wrapped.stream());
            expect(chunks).to.eql([]);
            expect(sliceRanges).to.eql([]);
            expect(readSizes).to.eql([]);
        });

        it("should avoid slicing when streaming a single-chunk blob", async () => {
            const bytes = makeSequenceBytes(6);
            const { blob, sliceRanges, readSizes } = createSpyBlob(bytes);
            const wrapped = new ChunkedReadBlob(blob, 8);

            const chunks = await readAllChunks(wrapped.stream());
            expect(chunks.length).to.equal(1);
            expect(Array.from(chunks[0])).to.eql(Array.from(bytes));
            expect(sliceRanges).to.eql([]);
            expect(readSizes).to.eql([6]);
        });

        it("should stream multi-chunk blobs in bounded chunks", async () => {
            const bytes = makeSequenceBytes(11);
            const { blob, readSizes } = createSpyBlob(bytes);
            const wrapped = new ChunkedReadBlob(blob, 4);

            const chunks = await readAllChunks(wrapped.stream());
            expect(chunks.map((c) => c.byteLength)).to.eql([4, 4, 3]);
            expect(readSizes).to.eql([4, 4, 3]);
            expect(Array.from(concatUint8Arrays(chunks))).to.eql(Array.from(bytes));
        });

        it("should snapshot blob.size so shrinking mid-stream errors instead of truncating silently", async () => {
            let backing = new Blob([makeSequenceBytes(10)]);
            const mutatingBlob = {
                get size() {
                    return backing.size;
                },
                type: "",
                slice(start, end) {
                    const slice = backing.slice(start, end);
                    if (start === 0) {
                        backing = new Blob([makeSequenceBytes(4)]);
                    }
                    return slice;
                },
                arrayBuffer() {
                    return backing.arrayBuffer();
                },
            };

            const wrapped = new ChunkedReadBlob(mutatingBlob, 4);
            await expectRejection(readAllChunks(wrapped.stream()), /Unexpected blob read size at offset 4: expected 4 bytes, got 0/);
        });

        it("should snapshot blob.size so growing mid-stream stops at the initial size", async () => {
            let backing = new Blob([makeSequenceBytes(6)]);
            const mutatingBlob = {
                get size() {
                    return backing.size;
                },
                type: "",
                slice(start, end) {
                    const slice = backing.slice(start, end);
                    if (start === 0) {
                        backing = new Blob([makeSequenceBytes(12)]);
                    }
                    return slice;
                },
                arrayBuffer() {
                    return backing.arrayBuffer();
                },
            };

            const wrapped = new ChunkedReadBlob(mutatingBlob, 4);
            const chunks = await readAllChunks(wrapped.stream());
            expect(chunks.map((c) => c.byteLength)).to.eql([4, 2]);
            expect(Array.from(concatUint8Arrays(chunks))).to.eql(Array.from(makeSequenceBytes(6)));
        });

        it("should handle cancellation while a chunk read is in flight without enqueuing", async () => {
            const enqueueSpy = sinon.spy(ReadableStreamDefaultController.prototype, "enqueue");
            let resolveRead;
            const deferredBlob = {
                size: 12,
                type: "",
                slice() {
                    return {
                        size: 4,
                        type: "",
                        slice() {
                            return this;
                        },
                        arrayBuffer() {
                            return new Promise((resolve) => {
                                resolveRead = resolve;
                            });
                        },
                    };
                },
                async arrayBuffer() {
                    return new Uint8Array(12).buffer;
                },
            };

            const wrapped = new ChunkedReadBlob(deferredBlob, 4);
            const reader = wrapped.stream().getReader();
            const pendingRead = reader.read();

            await new Promise((resolve) => setTimeout(resolve, 0));
            await reader.cancel("aborted");
            resolveRead(new Uint8Array(4).buffer);
            await new Promise((resolve) => setTimeout(resolve, 0));

            const result = await pendingRead;
            expect(result).to.eql({ done: true, value: undefined });
            expect(enqueueSpy.called).to.be(false);
        });
    });
});
