// Copyright 2026 Google LLC
//
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file or at
// https://developers.google.com/open-source/licenses/bsd

import { ChunkedReadBlob } from "../../resources/experimental/src/llama-cpp/chunked-read-blob.mjs";

describe("ChunkedReadBlob", () => {
    it("should read multi-chunk blobs via arrayBuffer(), bytes(), and text()", async () => {
        const blob = new Blob(["hello chunked world"], { type: "text/plain" });
        const sliceSpy = sinon.spy(blob, "slice");
        const wrapped = new ChunkedReadBlob(blob, 5);

        expect(wrapped.size).to.equal(blob.size);
        expect(wrapped.type).to.equal("text/plain");
        expect(await wrapped.text()).to.equal("hello chunked world");
        expect(sliceSpy.callCount).to.equal(4);
        expect(Array.from(await wrapped.bytes())).to.eql(Array.from(new Uint8Array(await blob.arrayBuffer())));
    });

    it("should read small and empty blobs without slicing", async () => {
        const empty = new ChunkedReadBlob(new Blob([]), 8);
        expect((await empty.arrayBuffer()).byteLength).to.equal(0);

        const blob = new Blob(["hello"]);
        const sliceSpy = sinon.spy(blob, "slice");
        const wrapped = new ChunkedReadBlob(blob, 8);
        expect(await wrapped.text()).to.equal("hello");
        expect(sliceSpy.called).to.be(false);
    });

    it("should preserve chunkSize across slice()", async () => {
        const wrapped = new ChunkedReadBlob(new Blob(["0123456789"]), 3);
        const sliced = wrapped.slice(2, 8, "text/plain");

        expect(sliced).to.be.a(ChunkedReadBlob);
        expect(sliced.size).to.equal(6);
        expect(sliced.type).to.equal("text/plain");
        expect(await sliced.text()).to.equal("234567");
    });

    it("should stream blobs in bounded chunks", async () => {
        const wrapped = new ChunkedReadBlob(new Blob(["abcdefghijk"]), 4);
        const reader = wrapped.stream().getReader();
        const chunks = [];
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            chunks.push(new TextDecoder().decode(value));
        }

        expect(chunks).to.eql(["abcd", "efgh", "ijk"]);
    });

    it("should reject invalid constructor arguments", () => {
        expect(() => new ChunkedReadBlob(null)).to.throwError();
        expect(() => new ChunkedReadBlob(new Blob(["a"]), 0)).to.throwError();
        expect(() => new ChunkedReadBlob(new Blob(["a"]), -1)).to.throwError();
    });

    it("should reject unexpected chunk read sizes", async () => {
        const badBlob = {
            size: 8,
            type: "",
            slice() {
                return this;
            },
            async arrayBuffer() {
                return new Uint8Array(3).buffer;
            },
        };

        let caught = null;
        try {
            await new ChunkedReadBlob(badBlob, 4).arrayBuffer();
        } catch (error) {
            caught = error;
        }
        expect(caught).to.be.an(Error);
        expect(caught.message).to.match(/Unexpected blob read size/);
    });
});
