// Copyright 2026 Google LLC
//
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file or at
// https://developers.google.com/open-source/licenses/bsd

/**
 * Experimental XNNPACK Wasm subgraph & kernel benchmark
 * (GEMM, Transformer, and MobileNet).
 */

import XnnpackBenchModule from "./build/xnnpack-bench.mjs";
import { AsyncBenchmarkStep, AsyncBenchmarkSuite, BenchmarkConnector } from "speedometer-utils/benchmark.mjs";
import { forceLayout, instantiatePrecompiled } from "speedometer-utils/helpers.mjs";
import { params } from "speedometer-utils/params.mjs";

const xnnpackWasmUrl = new URL("./build/xnnpack-bench.wasm", import.meta.url);

const RESULT_REGEX = /^RESULT\s+(\S+)\s+avg_ms=([0-9]*\.?[0-9]+(?:[eE][-+]?[0-9]+)?)\s+iters=(\d+)\s+warmup=(\d+)\s+total_ms=([0-9]*\.?[0-9]+(?:[eE][-+]?[0-9]+)?)\s+checksum=([0-9a-fA-F]+)\s*$/m;

/**
 * Three complementary top-level XNNPACK suites covering the core operations
 * that XNNPACK executes for local AI frameworks (LiteRT / MediaPipe / Gemma /
 * Qwen / vision models), compiled with Wasm SIMD, Wasm Relaxed SIMD (VNNI
 * sdot/usdot, FMA, relaxed clamp), and AVX-256 revectorization enabled (FP16
 * experiment disabled by default):
 *
 *   - gemm: Isolated linear layers (`xnn_define_fully_connected`) at LLM
 *     projection shapes for both single-token autoregressive decode (M=1 GEMV)
 *     and batched prefill (M=128 GEMM) across FP32, dynamically quantized
 *     INT8xINT8 (`qd8-qc8w`), and dynamically quantized INT8xINT4 (`qd8-qc4w`).
 *   - transformer: Upstream XNNPACK Gemma3-1B-shaped Transformer block
 *     (RMSNorm, dynamic activation quantization, QKV/MLP projections, 4D
 *     transpose, multi-head attention BMM + Softmax, GeGLU GELU) in QD8 and
 *     FP32.
 *   - mobilenet: Upstream XNNPACK vision CNN subgraphs (FP32 MobileNetV2,
 *     FP32 MobileNetV3-Large, QS8 INT8 MobileNetV2) exercising 1x1/3x3 IGEMM,
 *     3x3/5x5 depthwise convolutions, ReLU6 clamping, HardSwish, SE blocks,
 *     and static INT8 quantization/requantization.
 */
const XNNPACK_SUITES = {
    gemm: {
        appName: "XNNPACK-GEMM",
        subBenchmarks: [
            { name: "fp32-decode", args: ["fp32-decode"] },
            { name: "fp32-prefill", args: ["fp32-prefill"] },
            { name: "qd8-qc8w-decode", args: ["qd8-qc8w-decode"] },
            { name: "qd8-qc8w-prefill", args: ["qd8-qc8w-prefill"] },
            { name: "qd8-qc4w-decode", args: ["qd8-qc4w-decode"] },
            { name: "qd8-qc4w-prefill", args: ["qd8-qc4w-prefill"] },
        ],
    },
    transformer: {
        appName: "XNNPACK-Transformer",
        subBenchmarks: [
            { name: "qd8-transformer-block", args: ["qd8-transformer-block", "--min-warmup-iters=1", "--min-iters=2"] },
            { name: "fp32-transformer-block", args: ["fp32-transformer-block", "--min-warmup-iters=1", "--min-iters=2"] },
        ],
    },
    mobilenet: {
        appName: "XNNPACK-MobileNet",
        subBenchmarks: [
            { name: "fp32-mobilenet-v2", args: ["fp32-mobilenet-v2"] },
            { name: "fp32-mobilenet-v3-large", args: ["fp32-mobilenet-v3-large"] },
            { name: "qs8-mobilenet-v2", args: ["qs8-mobilenet-v2"] },
        ],
    },
};

function geometricMean(values) {
    const logSum = values.reduce((sum, v) => sum + Math.log(v), 0);
    return Math.exp(logSum / values.length);
}

export function parseXnnpackOutput(expectedName, stdout, stderr = "") {
    const match = stdout.match(RESULT_REGEX);
    if (!match || match[1] !== expectedName) {
        throw new Error(`Failed to parse XNNPACK "${expectedName}" output:\nstdout:\n${stdout}\nstderr:\n${stderr}`);
    }
    const avgMs = Number(match[2]);
    const iters = Number(match[3]);
    if (!Number.isFinite(avgMs) || avgMs <= 0 || !Number.isInteger(iters) || iters <= 0) {
        throw new Error(`Invalid XNNPACK "${expectedName}" timing value: avg_ms=${match[2]}, iters=${match[3]}\nstdout:\n${stdout}`);
    }
    return avgMs;
}

class XnnpackBenchmark {
    constructor(suiteName, suiteConfig) {
        this.suiteName = suiteName;
        this.suiteConfig = suiteConfig;
        this.wasmModule = null;
    }

    async init() {
        console.log(`Compiling XNNPACK Wasm module for ${this.suiteName} (not part of benchmark measurement)...`);
        this.wasmModule = await WebAssembly.compileStreaming(fetch(xnnpackWasmUrl));
        console.log(`XNNPACK Wasm module compiled; starting measured ${this.suiteName} benchmark runs...`);
    }

    /**
     * Runs a single sub-benchmark in a fresh Wasm module instance so linear
     * memory (including packed weight buffers) is released cleanly between runs.
     */
    async runSingle({ name, args }) {
        console.log(`Running XNNPACK (${this.suiteName}) ${name}...`);
        let stdout = "";
        let stderr = "";
        let exitCode = null;
        await new Promise((resolve, reject) => {
            XnnpackBenchModule({
                arguments: [...args],
                print: (line) => {
                    console.log(`  [${this.suiteName}:${name}] ${line}`);
                    stdout += `${line}\n`;
                },
                printErr: (line) => {
                    console.error(`  [${this.suiteName}:${name}] ${line}`);
                    stderr += `${line}\n`;
                },
                onExit: (code) => {
                    exitCode = code;
                },
                instantiateWasm: instantiatePrecompiled(this.wasmModule, reject),
            }).then(resolve, reject);
        });
        if (exitCode !== null && exitCode !== 0) {
            throw new Error(`XNNPACK "${name}" exited with code ${exitCode}:\nstdout:\n${stdout}\nstderr:\n${stderr}`);
        }
        return parseXnnpackOutput(name, stdout, stderr);
    }

    async runAllAndSummarize() {
        const steps = {};
        const stepTotals = [];
        for (const subBenchmark of this.suiteConfig.subBenchmarks) {
            const avgMs = await this.runSingle(subBenchmark);
            steps[subBenchmark.name] = { tests: {}, total: avgMs };
            stepTotals.push(avgMs);
        }
        return {
            steps,
            total: geometricMean(stepTotals),
        };
    }
}

function createXnnpackSuite(benchmark, subBenchmarks, subIterationCount) {
    const steps = Array.from({ length: subIterationCount }, (_, i) => {
        let parsedResult = null;
        const step = new AsyncBenchmarkStep(
            `sub-iter-${i + 1}`,
            async () => {
                parsedResult = null;
                forceLayout();
                parsedResult = await benchmark.runAllAndSummarize();
                forceLayout();
            },
            { measureAsync: false }
        );
        return {
            name: step.name,
            async runAndRecord(stepParams, suite, recordCallback) {
                await step.runAndRecord(stepParams, suite, recordCallback);
                if (!parsedResult) {
                    throw new Error(`XNNPACK step "${step.name}" produced no result.`);
                }
                return parsedResult;
            },
        };
    });
    const suite = new AsyncBenchmarkSuite("default", steps);
    return {
        async runAndRecord(stepParams, onProgress) {
            const response = await suite.runAndRecord(stepParams, onProgress);
            const measuredValues = response.result;

            // Transpose sub-iter -> sub-benchmark into sub-benchmark -> sub-iter:
            const subBenchmarkSteps = {};
            for (const { name } of subBenchmarks) {
                subBenchmarkSteps[name] = { steps: {}, total: 0 };
            }
            for (const [subIterName, subIterResult] of Object.entries(measuredValues.steps)) {
                for (const { name } of subBenchmarks) {
                    const val = subIterResult.steps[name].total;
                    subBenchmarkSteps[name].steps[subIterName] = { tests: {}, total: val };
                    subBenchmarkSteps[name].total += val;
                }
            }
            measuredValues.steps = subBenchmarkSteps;

            return response;
        },
    };
}

const appVersion = "fb58f19";

/**
 * Wires up the benchmark for one of the XNNPACK suites in `XNNPACK_SUITES`.
 *
 * @param {keyof typeof XNNPACK_SUITES} suiteName
 */
export async function initializeXnnpackBenchmark(suiteName) {
    const suiteConfig = XNNPACK_SUITES[suiteName];
    if (!suiteConfig) {
        throw new Error(`Unknown XNNPACK suite "${suiteName}", expected one of: ${Object.keys(XNNPACK_SUITES).join(", ")}`);
    }

    const { appName, subBenchmarks } = suiteConfig;
    try {
        const benchmark = new XnnpackBenchmark(suiteName, suiteConfig);
        await benchmark.init();

        /*--------- Running test suites ---------*/
        const suites = {
            default: createXnnpackSuite(benchmark, subBenchmarks, params.subIterationCount),
        };

        const benchmarkConnector = new BenchmarkConnector(suites, appName, appVersion);
        benchmarkConnector.connect();
    } catch (error) {
        console.error(`Failed to initialize ${appName} benchmark:`, error);
        throw error;
    }
}
