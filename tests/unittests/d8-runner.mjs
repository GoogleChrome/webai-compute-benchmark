// Copyright 2026 Google LLC
//
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file or at
// https://developers.google.com/open-source/licenses/bsd

import expect from "expect.js";
import { D8Response, D8TextDecoder, D8TextEncoder, D8URL, D8URLSearchParams, installD8Shim, normalizePath, resolveFilePath, toFileUrl } from "../../script/d8-shim.mjs";
import { configureConsoleSuppression, D8_BENCHMARKS, fail, parseCliArgs, resolveBundlePath } from "../../script/d8-runner.mjs";
import { BenchmarkConnector } from "../../resources/shared/benchmark.mjs";
import { createSubIteratedSuite, forceLayout, getVisualOutputCanvas } from "../../resources/shared/helpers.mjs";
import { isValidUrl, Params } from "../../resources/shared/params.mjs";
import { STEP_INVOKER_LOOKUP } from "../../resources/shared/step-invoker.mjs";

describe("d8-shim", () => {
    describe("normalizePath & resolveFilePath", () => {
        it("should normalize relative and absolute paths", () => {
            expect(normalizePath("/a/b/../c/./d")).to.equal("/a/c/d");
            expect(normalizePath("/a/b/")).to.equal("/a/b/");
            expect(normalizePath("a/b/../c")).to.equal("a/c");
            expect(normalizePath("./build/foo.wasm")).to.equal("build/foo.wasm");
        });

        it("should resolve file URLs and relative paths against baseDir", () => {
            expect(resolveFilePath("file:///tmp/work/a.wasm?v=1#top", "/other")).to.equal("/tmp/work/a.wasm");
            expect(resolveFilePath("file://localhost/tmp/work/a.wasm", "/other")).to.equal("/tmp/work/a.wasm");
            expect(resolveFilePath({ url: "file:///tmp/work/b.wasm" }, "/other")).to.equal("/tmp/work/b.wasm");
            expect(resolveFilePath("./build/foo.wasm", "/repo/resources/experimental/dist-d8")).to.equal("/repo/resources/experimental/dist-d8/build/foo.wasm");
            expect(resolveFilePath("../models/m.bin", "/repo/resources/experimental/dist-d8")).to.equal("/repo/resources/experimental/models/m.bin");
            expect(() => resolveFilePath("https://example.com/model.bin", "/repo")).to.throwError(/Unsupported URL scheme/);
            expect(() => resolveFilePath("data:application/wasm;base64,AA==", "/repo")).to.throwError(/Unsupported URL scheme/);
        });

        it("should convert paths to file URLs safely and preserve special path characters", () => {
            expect(toFileUrl("/tmp/run#1/100% dir/a?b.mjs")).to.equal("file:///tmp/run%231/100%25%20dir/a%3Fb.mjs");
            expect(toFileUrl("bench.mjs", "/mock")).to.equal("file:///mock/bench.mjs");
            expect(() => toFileUrl("dist-d8/bench.mjs")).to.throwError(/relative path/i);

            const resolved = new D8URL("./test.wasm", "/tmp/run#1/100% dir/a?b.mjs");
            expect(resolveFilePath(resolved)).to.equal("/tmp/run#1/100% dir/test.wasm");
        });
    });

    describe("D8URL & D8URLSearchParams", () => {
        it("should resolve relative URLs against file:// URLs and bare d8 paths", () => {
            const fromFileUrl = new D8URL("./build/eig33.wasm", "file:///repo/dist-d8/eigen-eig33.mjs");
            expect(fromFileUrl.protocol).to.equal("file:");
            expect(fromFileUrl.pathname).to.equal("/repo/dist-d8/build/eig33.wasm");
            expect(fromFileUrl.href).to.equal("file:///repo/dist-d8/build/eig33.wasm");

            const fromBarePath = new D8URL(".", "/repo/dist-d8/eigen-eig33.mjs");
            expect(fromBarePath.href).to.equal("file:///repo/dist-d8/");

            const httpUrl = D8URL.parse("resources/config.json", "http://www.example.com");
            expect(httpUrl.protocol).to.equal("http:");
            expect(httpUrl.href).to.equal("http://www.example.com/resources/config.json");
            expect(D8URL.parse("")).to.be(null);
        });

        it("should handle protocol-relative, empty, and fragment-only relative URLs", () => {
            const protoRel = new D8URL("//other.example/path?q=1#h", "https://example.com/dir/page");
            expect(protoRel.protocol).to.equal("https:");
            expect(protoRel.host).to.equal("other.example");
            expect(protoRel.pathname).to.equal("/path");
            expect(protoRel.href).to.equal("https://other.example/path?q=1#h");

            const emptyRel = new D8URL("", "https://example.com/a?x=1#old");
            expect(emptyRel.href).to.equal("https://example.com/a?x=1");

            const fragRel = new D8URL("#top", "https://example.com/a?x=1#old");
            expect(fragRel.href).to.equal("https://example.com/a?x=1#top");
            expect(fragRel.search).to.equal("?x=1");
            expect(fragRel.hash).to.equal("#top");
        });

        it("should sanitize tabs/newlines and block javascript:/data: bypasses in isValidUrl", () => {
            const prevURL = globalThis.URL;
            try {
                globalThis.URL = D8URL;
                expect(isValidUrl("javascript:alert(1)\nfoo")).to.be(false);
                expect(isValidUrl("java\tscript:alert(1)")).to.be(false);
                expect(isValidUrl("java\r\nscript:alert(1)")).to.be(false);
                expect(isValidUrl("\u0001javascript:alert(1)")).to.be(false);
                expect(isValidUrl("data:text/html,\n<script>alert(1)</script>")).to.be(false);
                expect(isValidUrl("https://example.com/suite.html")).to.be(true);
                expect(isValidUrl("resources/config.json")).to.be(true);
            } finally {
                globalThis.URL = prevURL;
            }
        });

        it("should parse, mutate, and serialize query parameters including malformed escapes", () => {
            const sp = new D8URLSearchParams("?iterationCount=2&subIterationCount=4");
            expect(sp.has("iterationCount")).to.be(true);
            expect(sp.get("iterationCount")).to.equal("2");
            sp.set("iterationCount", "5");
            sp.delete("subIterationCount");
            expect(sp.toString()).to.equal("iterationCount=5");

            const malformed = new D8URLSearchParams("?a=100%&b=%E0%A4%A&c=%E0%A4&d=hello+world");
            expect(malformed.get("a")).to.equal("100%");
            expect(malformed.get("b")).to.equal("\ufffd%A");
            expect(malformed.get("c")).to.equal("\ufffd");
            expect(malformed.get("d")).to.equal("hello world");
        });
    });

    describe("D8TextEncoder & D8TextDecoder", () => {
        it("should round-trip ASCII, multi-byte UTF-8, and astral code points", () => {
            const encoder = new D8TextEncoder();
            const decoder = new D8TextDecoder();
            const sample = "Hello, 世界! 🚀";
            const encoded = encoder.encode(sample);
            expect(decoder.decode(encoded)).to.equal(sample);
        });

        it("should replace unpaired surrogates in D8TextEncoder", () => {
            const encoder = new D8TextEncoder();
            expect(Array.from(encoder.encode("\uD800"))).to.eql([0xef, 0xbf, 0xbd]);
            expect(Array.from(encoder.encode("\uDC00"))).to.eql([0xef, 0xbf, 0xbd]);
        });

        it("should validate UTF-8 sequences and honor fatal/ignoreBOM options", () => {
            const decoder = new D8TextDecoder();
            // Truncated 2-byte lead must not swallow following ASCII.
            expect(decoder.decode(new Uint8Array([0xc2, 0x41]))).to.equal("\ufffdA");
            // Overlong encodings, surrogates, and > U+10FFFF must emit replacement characters.
            expect(decoder.decode(new Uint8Array([0xc0, 0x80]))).to.equal("\ufffd\ufffd");
            expect(decoder.decode(new Uint8Array([0xe0, 0x80, 0xaf]))).to.equal("\ufffd\ufffd\ufffd");
            expect(decoder.decode(new Uint8Array([0xed, 0xa0, 0x80]))).to.equal("\ufffd\ufffd\ufffd");
            expect(decoder.decode(new Uint8Array([0xf4, 0x90, 0x80, 0x80]))).to.equal("\ufffd\ufffd\ufffd\ufffd");
            // BOM stripping vs ignoreBOM.
            const withBom = new Uint8Array([0xef, 0xbb, 0xbf, 0x41]);
            expect(decoder.decode(withBom)).to.equal("A");
            expect(new D8TextDecoder("utf-8", { ignoreBOM: true }).decode(withBom)).to.equal("\ufeffA");
            // Fatal mode throws TypeError on invalid bytes.
            const fatalDecoder = new D8TextDecoder("utf-8", { fatal: true });
            expect(() => fatalDecoder.decode(new Uint8Array([0xc2, 0x41]))).to.throwError((err) => {
                expect(err).to.be.a(TypeError);
            });
        });

        it("should decode UTF-16LE buffers, strip BOM, and handle trailing odd bytes", () => {
            const decoder = new D8TextDecoder("utf-16le");
            const bytes = new Uint8Array([0x41, 0x00, 0x42, 0x00]);
            expect(decoder.decode(bytes)).to.equal("AB");

            const withBom = new Uint8Array([0xff, 0xfe, 0x41, 0x00]);
            expect(decoder.decode(withBom)).to.equal("A");
            expect(new D8TextDecoder("utf-16le", { ignoreBOM: true }).decode(withBom)).to.equal("\ufeffA");

            expect(decoder.decode(new Uint8Array([0x41, 0x00, 0x42]))).to.equal("A\ufffd");
            expect(() => new D8TextDecoder("utf-16le", { fatal: true }).decode(new Uint8Array([0x41]))).to.throwError((err) => {
                expect(err).to.be.a(TypeError);
            });
        });
    });

    describe("D8Response & installD8Shim", () => {
        it("should preserve case-insensitive Content-Length and slice ArrayBufferViews", async () => {
            const backing = new Uint8Array([10, 20, 30, 40, 50]);
            const sliceView = backing.subarray(1, 4);
            const res = new D8Response(sliceView, { headers: { "Content-Length": "999" } });
            expect(res.headers.get("content-length")).to.equal("999");
            const ab = await res.arrayBuffer();
            expect(ab).to.be.an(ArrayBuffer);
            expect(Array.from(new Uint8Array(ab))).to.eql([20, 30, 40]);

            const reader = res.body.getReader();
            const chunk = await reader.read();
            expect(chunk.done).to.be(false);
            expect(Array.from(chunk.value)).to.eql([20, 30, 40]);
            expect((await reader.read()).done).to.be(true);
        });

        it("should install fetch, WebAssembly.compileStreaming, timeOrigin, and deterministic crypto", async () => {
            // Minimal valid empty Wasm module: \0asm\1\0\0\0
            const minimalWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]).buffer;
            const files = new Map([["/mock/test.wasm", minimalWasm]]);
            const target = {
                performance: { now: () => 42 },
                WebAssembly: {
                    compile: WebAssembly.compile.bind(WebAssembly),
                    instantiate: WebAssembly.instantiate.bind(WebAssembly),
                },
            };

            const beforeTimeOrigin = Date.now();
            installD8Shim(target, {
                baseDir: "/mock",
                entryUrl: "/mock/bench.mjs",
                readBuffer: (p) => {
                    if (p === "/mock/unreadable.wasm") {
                        throw new Error("EACCES: permission denied");
                    }
                    return files.get(p);
                },
                fileExists: (p) => files.has(p) || p === "/mock/unreadable.wasm" || p === "/mock/null.wasm",
                force: true,
            });
            const afterTimeOrigin = Date.now();

            expect(target.performance.timeOrigin).to.be.within(beforeTimeOrigin - 42, afterTimeOrigin - 42);
            expect(target.performance.mark("m").startTime).to.equal(42);
            expect(target.location.href).to.equal("file:///mock/bench.mjs");

            const okRes = await target.fetch(new target.URL("./test.wasm", target.location.href));
            expect(okRes.ok).to.be(true);
            expect(okRes.status).to.equal(200);
            expect(okRes.headers.get("content-length")).to.equal("8");

            const missingRes = await target.fetch("./missing.wasm");
            expect(missingRes.ok).to.be(false);
            expect(missingRes.status).to.equal(404);

            const nullRes = await target.fetch("./null.wasm");
            expect(nullRes.ok).to.be(false);
            expect(nullRes.status).to.equal(404);

            let readErr = null;
            try {
                await target.fetch("./unreadable.wasm");
            } catch (err) {
                readErr = err;
            }
            expect(readErr?.message).to.contain("EACCES");

            let schemeErr = null;
            try {
                await target.fetch("https://example.com/remote.wasm");
            } catch (err) {
                schemeErr = err;
            }
            expect(schemeErr).to.be.a(TypeError);

            const mod = await target.WebAssembly.compileStreaming(target.fetch("./test.wasm"));
            expect(mod).to.be.a(WebAssembly.Module);

            const randA = new Uint8Array(8);
            target.crypto.getRandomValues(randA);
            expect(randA.some((b) => b !== 0)).to.be(true);

            // Verify deterministic PRNG produces identical output on a fresh shim install.
            const targetB = {};
            installD8Shim(targetB, { force: true });
            const randB = new Uint8Array(8);
            targetB.crypto.getRandomValues(randB);
            expect(Array.from(randB)).to.eql(Array.from(randA));
            expect(targetB.location.href).to.equal("file:///");
        });
    });
});

describe("d8-runner & headless shared harness", () => {
    it("should parse CLI flags and reject invalid values", () => {
        const parsed = parseCliArgs(["eigen-eig33", "-i", "2", "--sub-iterations=4", "--json", "--quiet"]);
        expect(parsed).to.eql({
            target: "eigen-eig33",
            list: false,
            help: false,
            iterations: 2,
            subIterations: 4,
            warmupBeforeSync: 0,
            waitBeforeSync: 0,
            quiet: true,
            json: true,
        });
        expect(Object.keys(D8_BENCHMARKS).length).to.equal(12);
        expect(parseCliArgs(["ggml", "--warmup-before-sync=0", "--wait-before-sync=0"])).to.eql({
            target: "ggml",
            list: false,
            help: false,
            iterations: 3,
            subIterations: 5,
            warmupBeforeSync: 0,
            waitBeforeSync: 0,
            quiet: false,
            json: false,
        });
        expect(() => parseCliArgs(["ggml", "--iterations=0"])).to.throwError(/Invalid value/);
        expect(() => parseCliArgs(["ggml", "--iterations=1.5"])).to.throwError(/Invalid value/);
        expect(() => parseCliArgs(["ggml", "--iterations=1e2"])).to.throwError(/Invalid value/);
        expect(() => parseCliArgs(["ggml", "--warmup-before-sync="])).to.throwError(/Invalid value/);
        expect(() => parseCliArgs(["ggml", "--wait-before-sync", "   "])).to.throwError(/Invalid value/);
        expect(() => parseCliArgs(["ggml", "-i"])).to.throwError(/Missing value/);
        expect(() => parseCliArgs(["ggml", "--unknown"])).to.throwError(/Unknown option/);
    });

    it("should fail via quit, process.exit, or throwing when neither exists", () => {
        const errors = [];
        const fakeConsole = { error: (msg) => errors.push(msg) };

        let quitCode = null;
        fail("quit-err", {
            console: fakeConsole,
            quit: (code) => {
                quitCode = code;
            },
        });
        expect(quitCode).to.equal(1);

        let exitCode = null;
        fail("exit-err", {
            console: fakeConsole,
            process: {
                exit: (code) => {
                    exitCode = code;
                },
            },
        });
        expect(exitCode).to.equal(1);

        expect(() => fail("throw-err", { console: fakeConsole })).to.throwError(/throw-err/);
        expect(errors).to.eql(["quit-err", "exit-err", "throw-err"]);
    });

    it("should handle missing URL and missing URL.parse safely in isValidUrl", () => {
        const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, "URL");
        const PrevURL = globalThis.URL;
        try {
            delete globalThis.URL;
            expect(isValidUrl("https://example.com/config.json")).to.be(false);

            globalThis.URL = class URLWithoutParse {
                constructor(input, base) {
                    return new PrevURL(input, base);
                }
            };
            expect(isValidUrl("https://example.com/config.json")).to.be(true);
            expect(isValidUrl("javascript:alert(1)")).to.be(false);
        } finally {
            if (prevDescriptor) {
                Object.defineProperty(globalThis, "URL", prevDescriptor);
            } else {
                globalThis.URL = PrevURL;
            }
        }
    });

    it("should honor waitBeforeSync in plain d8 even when setTimeout ignores delays", async () => {
        const prevD8 = globalThis.d8;
        const prevSetTimeout = globalThis.setTimeout;
        let setTimeoutCalled = false;
        try {
            globalThis.d8 = {};
            globalThis.setTimeout = (fn) => {
                setTimeoutCalled = true;
                fn();
                return 1;
            };
            const DirectStepInvoker = STEP_INVOKER_LOOKUP.direct;
            const start = performance.now();
            const invoker = new DirectStepInvoker(
                () => {},
                () => {},
                () => "ok",
                { waitBeforeSync: 25 }
            );
            const result = await invoker.start();
            const elapsed = performance.now() - start;
            expect(result).to.equal("ok");
            expect(setTimeoutCalled).to.be(false);
            expect(elapsed).to.be.greaterThan(15);
        } finally {
            globalThis.d8 = prevD8;
            globalThis.setTimeout = prevSetTimeout;
        }
    });

    it("should not prematurely time out async teardown disposers in plain d8", async () => {
        const prevD8 = globalThis.d8;
        const prevSetTimeout = globalThis.setTimeout;
        const prevClearTimeout = globalThis.clearTimeout;
        const prevWaitAsync = globalThis.Atomics?.waitAsync;
        const prevTeardown = globalThis.__benchmarkTeardown;
        const realSetTimeout = prevSetTimeout;
        const warnings = [];
        const prevWarn = console.warn;
        try {
            globalThis.d8 = {};
            // Simulate plain d8: setTimeout fires immediately on next tick and clearTimeout may be absent.
            globalThis.setTimeout = (fn) => {
                realSetTimeout(fn, 0);
                return 1;
            };
            globalThis.clearTimeout = undefined;
            console.warn = (...args) => warnings.push(args.join(" "));

            const teardownMod = await import(`../../resources/shared/workload-teardown.mjs?test=${Date.now()}`);
            let disposed = false;
            teardownMod.registerTeardown(async () => {
                await new Promise((resolve) => realSetTimeout(resolve, 15));
                disposed = true;
            });
            await teardownMod.teardownWorkload();
            expect(disposed).to.be(true);
            expect(warnings).to.eql([]);
        } finally {
            console.warn = prevWarn;
            globalThis.d8 = prevD8;
            globalThis.setTimeout = prevSetTimeout;
            globalThis.clearTimeout = prevClearTimeout;
            if (prevWaitAsync !== undefined) {
                globalThis.Atomics.waitAsync = prevWaitAsync;
            }
            globalThis.__benchmarkTeardown = prevTeardown;
        }
    });

    it("should resolve bundle paths to absolute paths and reject ambiguous CWD-relative paths without cwd", () => {
        const existing = new Set(["/repo/resources/experimental/dist-d8/ggml.mjs", "/other/custom.mjs", "dist-d8/ggml.mjs"]);
        const fileExists = (p) => existing.has(p);

        expect(resolveBundlePath("ggml", "/repo", fileExists)).to.equal("/repo/resources/experimental/dist-d8/ggml.mjs");
        expect(resolveBundlePath("/other/custom.mjs", "/repo", fileExists)).to.equal("/other/custom.mjs");
        expect(resolveBundlePath("resources/experimental/dist-d8/ggml.mjs", "/repo", fileExists)).to.equal("/repo/resources/experimental/dist-d8/ggml.mjs");
        expect(resolveBundlePath("dist-d8/ggml.mjs", "/repo", fileExists, "/repo/resources/experimental")).to.equal("/repo/resources/experimental/dist-d8/ggml.mjs");
        expect(() => resolveBundlePath("dist-d8/ggml.mjs", "/repo", fileExists)).to.throwError(/CWD-relative/);
    });

    it("should suppress stdout console methods under --json and --quiet and restore them", () => {
        const logs = [];
        const warns = [];
        const errors = [];
        const fakeConsole = {
            log: (...a) => logs.push(a.join(" ")),
            info: (...a) => logs.push(a.join(" ")),
            debug: (...a) => logs.push(a.join(" ")),
            warn: (...a) => warns.push(a.join(" ")),
            error: (...a) => errors.push(a.join(" ")),
        };

        const jsonMode = configureConsoleSuppression(fakeConsole, { json: true });
        fakeConsole.log("hidden");
        fakeConsole.info("hidden-info");
        fakeConsole.debug("hidden-debug");
        fakeConsole.warn("routed-to-stderr");
        jsonMode.originalLog('{"ok":true}');
        expect(logs).to.eql(['{"ok":true}']);
        expect(warns).to.eql([]);
        expect(errors).to.eql(["routed-to-stderr"]);
        jsonMode.restore();

        fakeConsole.warn("restored-warn");
        expect(warns).to.eql(["restored-warn"]);

        const quietMode = configureConsoleSuppression(fakeConsole, { quiet: true, json: true });
        fakeConsole.warn("silenced-in-quiet");
        expect(errors).to.eql(["routed-to-stderr"]);
        quietMode.restore();
    });

    it("should run createSubIteratedSuite and BenchmarkConnector headlessly without window or document", async () => {
        expect(typeof window).to.equal("undefined");
        expect(typeof document).to.equal("undefined");
        expect(forceLayout()).to.be(null);
        expect(await getVisualOutputCanvas(10, 10)).to.eql({ ctx: null, canvas: null });

        let runs = 0;
        const suite = createSubIteratedSuite(
            {
                async run() {
                    runs++;
                    return { tests: {}, total: runs * 10 };
                },
            },
            3
        );
        const params = new Params(new Map([["measurementMethod", "direct"]]));
        const { result } = await suite.runAndRecord(params);
        expect(runs).to.equal(3);
        expect(result.total).to.equal(60);

        let connectedName = null;
        const prevHost = globalThis.__benchmarkHost;
        try {
            globalThis.__benchmarkHost = {
                onConnect(connector, hostParams) {
                    connectedName = connector.name;
                    expect(hostParams).to.be.a(Params);
                    return "handled";
                },
            };
            const connector = new BenchmarkConnector({ default: suite }, "TestBench", "1.0.0");
            expect(connector.connect()).to.equal("handled");
            expect(connectedName).to.equal("TestBench");
        } finally {
            globalThis.__benchmarkHost = prevHost;
        }
    });
});
