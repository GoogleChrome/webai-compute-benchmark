// Copyright 2026 Google LLC
//
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file or at
// https://developers.google.com/open-source/licenses/bsd

/**
 * CLI runner for executing individual webai-compute-benchmark workloads in V8's d8 shell.
 *
 * Usage:
 *   d8 [v8-flags...] script/d8-runner.mjs -- <benchmark-name-or-bundle-path> [options]
 *
 * Examples:
 *   d8 script/d8-runner.mjs -- --list
 *   d8 script/d8-runner.mjs -- eigen-eig33
 *   d8 --perf-prof --perf-prof-annotate-wasm script/d8-runner.mjs -- ncnn-resnet50-int8 -i 1 -s 3
 *   d8 script/d8-runner.mjs -- ggml --iterations=2 --sub-iterations=3 --json
 */

import { dirname, installD8Shim, normalizePath } from "./d8-shim.mjs";

export const D8_BENCHMARKS = Object.freeze({
    "eigen-eig33": "resources/experimental/dist-d8/eigen-eig33.mjs",
    "eigen-geometry": "resources/experimental/dist-d8/eigen-geometry.mjs",
    ggml: "resources/experimental/dist-d8/ggml.mjs",
    meshoptimizer: "resources/experimental/dist-d8/meshoptimizer.mjs",
    "microkernels-mac": "resources/experimental/dist-d8/microkernels-mac.mjs",
    "microkernels-convert": "resources/experimental/dist-d8/microkernels-convert.mjs",
    "ncnn-resnet50-int8": "resources/experimental/dist-d8/ncnn-resnet50-int8.mjs",
    "ncnn-efficientnetv2-b0": "resources/experimental/dist-d8/ncnn-efficientnetv2-b0.mjs",
    "ncnn-yolov4-tiny": "resources/experimental/dist-d8/ncnn-yolov4-tiny.mjs",
    "tract-onnx-mobilenet-v2": "resources/experimental/dist-d8/tract-onnx-mobilenet-v2.mjs",
    "tract-pytorch-resnet": "resources/experimental/dist-d8/tract-pytorch-resnet.mjs",
    "tract-tflite-mobilenet-v3": "resources/experimental/dist-d8/tract-tflite-mobilenet-v3.mjs",
});

function printUsage() {
    const names = Object.keys(D8_BENCHMARKS)
        .map((name) => `  - ${name}`)
        .join("\n");
    console.log(`Usage:
  d8 [v8-flags...] script/d8-runner.mjs -- <benchmark-or-bundle-path> [options]

Options:
  -l, --list                    List available d8 benchmark names
  -i, --iterations <N>          Number of outer iterations (default: 3)
  -s, --sub-iterations <N>      Number of sub-iterations per iteration (default: 5)
  --warmup-before-sync <MS>     Busy-wait warmup duration in ms before each step (default: 0)
  --wait-before-sync <MS>       Delay in ms before each step (default: 0)
  -q, --quiet                   Suppress verbose benchmark logs, print summary only
  --json                        Emit machine-readable JSON summary only
  -h, --help                    Show this help message

Available benchmarks (build first with 'npm run build:d8'):
${names}`);
}

function parseIntArg(flagName, rawValue, minValue = 1) {
    if (rawValue === undefined) {
        throw new Error(`Missing value for ${flagName} (expected integer >= ${minValue}).`);
    }
    const trimmed = typeof rawValue === "string" ? rawValue.trim() : "";
    if (!/^[+-]?\d+$/.test(trimmed)) {
        throw new Error(`Invalid value for ${flagName}: '${rawValue}' (expected integer >= ${minValue}).`);
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < minValue) {
        throw new Error(`Invalid value for ${flagName}: '${rawValue}' (expected integer >= ${minValue}).`);
    }
    return parsed;
}

export function parseCliArgs(argv) {
    const options = {
        target: null,
        list: false,
        help: false,
        iterations: 3,
        subIterations: 5,
        warmupBeforeSync: 0,
        waitBeforeSync: 0,
        quiet: false,
        json: false,
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "-h" || arg === "--help") {
            options.help = true;
        } else if (arg === "-l" || arg === "--list") {
            options.list = true;
        } else if (arg === "-q" || arg === "--quiet") {
            options.quiet = true;
        } else if (arg === "--json") {
            options.json = true;
        } else if (arg === "-i" || arg === "--iterations") {
            options.iterations = parseIntArg(arg, argv[++i], 1);
        } else if (arg.startsWith("--iterations=")) {
            options.iterations = parseIntArg("--iterations", arg.slice("--iterations=".length), 1);
        } else if (arg === "-s" || arg === "--sub-iterations") {
            options.subIterations = parseIntArg(arg, argv[++i], 1);
        } else if (arg.startsWith("--sub-iterations=")) {
            options.subIterations = parseIntArg("--sub-iterations", arg.slice("--sub-iterations=".length), 1);
        } else if (arg === "--warmup-before-sync") {
            options.warmupBeforeSync = parseIntArg(arg, argv[++i], 0);
        } else if (arg.startsWith("--warmup-before-sync=")) {
            options.warmupBeforeSync = parseIntArg("--warmup-before-sync", arg.slice("--warmup-before-sync=".length), 0);
        } else if (arg === "--wait-before-sync") {
            options.waitBeforeSync = parseIntArg(arg, argv[++i], 0);
        } else if (arg.startsWith("--wait-before-sync=")) {
            options.waitBeforeSync = parseIntArg("--wait-before-sync", arg.slice("--wait-before-sync=".length), 0);
        } else if (arg.startsWith("-")) {
            throw new Error(`Unknown option: ${arg}`);
        } else if (!options.target) {
            options.target = arg;
        } else {
            throw new Error(`Unexpected extra argument: ${arg}`);
        }
    }

    return options;
}

function getRepoRoot() {
    let scriptPath = import.meta.url;
    if (scriptPath.startsWith("file://")) {
        scriptPath = decodeURIComponent(scriptPath.slice("file://".length));
    }
    return dirname(dirname(scriptPath));
}

export function resolveBundlePath(target, repoRoot, fileExists, cwd = undefined) {
    if (Object.prototype.hasOwnProperty.call(D8_BENCHMARKS, target)) {
        return normalizePath(`${repoRoot}/${D8_BENCHMARKS[target]}`);
    }
    if (target.startsWith("/")) {
        return normalizePath(target);
    }
    const repoCandidate = normalizePath(`${repoRoot}/${target}`);
    if (!fileExists || fileExists(repoCandidate)) {
        return repoCandidate;
    }
    if (cwd && cwd.startsWith("/")) {
        const cwdCandidate = normalizePath(`${cwd}/${target}`);
        if (fileExists(cwdCandidate)) {
            return cwdCandidate;
        }
    }
    if (fileExists(target)) {
        throw new Error(`Cannot load CWD-relative bundle path '${target}' in d8 because dynamic import() resolves relative to script/d8-runner.mjs. Pass a benchmark name, a repository-root-relative path, or an absolute path instead.`);
    }
    return repoCandidate;
}

export function configureConsoleSuppression(consoleObj, { quiet = false, json = false } = {}) {
    const originalLog = consoleObj.log.bind(consoleObj);
    const suppress = quiet || json;
    if (!suppress) {
        return { originalLog, restore() {} };
    }
    const saved = {
        log: consoleObj.log,
        info: consoleObj.info,
        debug: consoleObj.debug,
        warn: consoleObj.warn,
    };
    const originalError = typeof consoleObj.error === "function" ? consoleObj.error.bind(consoleObj) : () => {};
    consoleObj.log = () => {};
    if (typeof consoleObj.info === "function") {
        consoleObj.info = () => {};
    }
    if (typeof consoleObj.debug === "function") {
        consoleObj.debug = () => {};
    }
    if (typeof consoleObj.warn === "function") {
        // In d8, console.warn writes to stdout rather than stderr. Redirect to stderr in --json mode
        // (unless --quiet is also set) so stdout remains valid JSON.
        consoleObj.warn = json && !quiet ? (...args) => originalError(...args) : () => {};
    }
    return {
        originalLog,
        restore() {
            consoleObj.log = saved.log;
            if (saved.info !== undefined) {
                consoleObj.info = saved.info;
            }
            if (saved.debug !== undefined) {
                consoleObj.debug = saved.debug;
            }
            if (saved.warn !== undefined) {
                consoleObj.warn = saved.warn;
            }
        },
    };
}

function summarizeNumbers(values) {
    const sum = values.reduce((acc, v) => acc + v, 0);
    const mean = sum / values.length;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const allPositive = values.every((v) => v > 0);
    const geomean = allPositive ? Math.exp(values.reduce((acc, v) => acc + Math.log(v), 0) / values.length) : 0;
    return { mean, geomean, min, max, values };
}

function aggregateSteps(iterationStepsList) {
    const stepNames = Object.keys(iterationStepsList[0] ?? {});
    const aggregated = {};
    for (const stepName of stepNames) {
        const entries = iterationStepsList.map((steps) => steps[stepName]).filter(Boolean);
        const totals = entries.map((e) => e.total);
        const summary = summarizeNumbers(totals);
        const unit = entries[0]?.unit ?? "ms";
        const childStepsList = entries.map((e) => e.steps).filter(Boolean);
        aggregated[stepName] = {
            unit,
            ...summary,
            ...(childStepsList.length === entries.length ? { steps: aggregateSteps(childStepsList) } : {}),
        };
    }
    return aggregated;
}

function formatSummaryText(report) {
    const lines = [];
    lines.push("================================================================================");
    lines.push(`Benchmark: ${report.name} (${report.version})`);
    lines.push(`Iterations: ${report.config.iterationCount}, Sub-iterations: ${report.config.subIterationCount}`);
    lines.push(`Total (ms): mean=${report.total.mean.toFixed(2)}, geomean=${report.total.geomean.toFixed(2)}, min=${report.total.min.toFixed(2)}, max=${report.total.max.toFixed(2)}`);
    lines.push(`Per-iteration totals (ms): ${report.total.values.map((v) => v.toFixed(2)).join(", ")}`);

    function appendStepLines(steps, indent) {
        for (const [stepName, info] of Object.entries(steps)) {
            lines.push(`${indent}${stepName} (${info.unit}): mean=${info.mean.toFixed(2)}, min=${info.min.toFixed(2)}, max=${info.max.toFixed(2)}`);
            if (info.steps) {
                appendStepLines(info.steps, `${indent}  `);
            }
        }
    }

    if (Object.keys(report.steps).length > 0) {
        lines.push("Breakdown:");
        appendStepLines(report.steps, "  ");
    }
    lines.push("================================================================================");
    return lines.join("\n");
}

export function fail(message, host = globalThis) {
    (host.console ?? console).error(message);
    if (typeof host.quit === "function") {
        host.quit(1);
        return;
    }
    if (typeof host.process?.exit === "function") {
        host.process.exit(1);
        return;
    }
    throw new Error(message);
}

async function main() {
    const argv = Array.isArray(globalThis.arguments) ? globalThis.arguments : [];
    let options;
    try {
        options = parseCliArgs(argv);
    } catch (error) {
        fail(`Error: ${error.message}`);
        return;
    }

    if (options.help) {
        printUsage();
        return;
    }

    if (options.list) {
        for (const [name, relPath] of Object.entries(D8_BENCHMARKS)) {
            console.log(`${name}\t${relPath}`);
        }
        return;
    }

    if (!options.target) {
        printUsage();
        fail("Error: Missing benchmark name or bundle path.");
        return;
    }

    const repoRoot = getRepoRoot();
    const fileExists = typeof globalThis.d8?.file?.exists === "function" ? (p) => globalThis.d8.file.exists(p) : null;
    const cwd = typeof process !== "undefined" && typeof process.cwd === "function" ? process.cwd() : undefined;
    let bundlePath;
    try {
        bundlePath = resolveBundlePath(options.target, repoRoot, fileExists, cwd);
    } catch (error) {
        fail(`Error: ${error.message}`);
        return;
    }

    if (fileExists && !fileExists(bundlePath)) {
        fail(`Error: Benchmark bundle not found at ${bundlePath}.\nRun 'npm run build:d8' to build the d8 bundles first.`);
        return;
    }

    const suppressLogs = options.quiet || options.json;
    const { originalLog: originalConsoleLog, restore: restoreConsole } = configureConsoleSuppression(console, {
        quiet: options.quiet,
        json: options.json,
    });

    const benchmarkParams = {
        iterationCount: String(options.iterations),
        subIterationCount: String(options.subIterations),
        warmupBeforeSync: String(options.warmupBeforeSync),
        waitBeforeSync: String(options.waitBeforeSync),
        measurementMethod: "direct",
    };

    globalThis.__benchmarkParams = benchmarkParams;

    let isConnected = false;
    let resolveConnected;
    let rejectConnected;
    const connectedPromise = new Promise((resolve, reject) => {
        resolveConnected = resolve;
        rejectConnected = reject;
    });
    // Prevent an unhandled rejection if bundle loading rejects before awaiting connectedPromise.
    connectedPromise.catch(() => {});

    globalThis.__benchmarkHost = {
        onConnect(connector, params) {
            isConnected = true;
            resolveConnected({ connector, params });
        },
        onError(error) {
            if (!isConnected) {
                rejectConnected(error);
            }
        },
    };

    const previousOnError = globalThis.onerror;
    globalThis.onerror = (message, _source, _lineno, _colno, error) => {
        if (!isConnected) {
            rejectConnected(error ?? new Error(String(message)));
            return true;
        }
        if (typeof previousOnError === "function") {
            return previousOnError(message, _source, _lineno, _colno, error);
        }
        return false;
    };

    installD8Shim(globalThis, {
        baseDir: dirname(bundlePath),
        entryUrl: bundlePath,
    });

    let failureMessage = null;
    try {
        let loadedAsModule = false;
        if (bundlePath.endsWith(".mjs")) {
            loadedAsModule = true;
            await import(bundlePath);
        } else if (typeof globalThis.d8?.file?.execute === "function") {
            globalThis.d8.file.execute(bundlePath);
        } else {
            loadedAsModule = true;
            await import(bundlePath);
        }

        if (loadedAsModule && !isConnected) {
            // Allow already-queued microtasks to settle before failing instead of hanging silently at exit 0.
            await Promise.resolve();
            if (!isConnected) {
                rejectConnected(new Error(`Bundle "${bundlePath}" loaded without calling BenchmarkConnector.connect().`));
            }
        }

        const { connector, params } = await connectedPromise;
        globalThis.onerror = previousOnError;
        const suite = connector.suites.default;
        if (!suite) {
            throw new Error(`Suite "default" not found in ${connector.name}.`);
        }

        const iterationResults = [];
        try {
            for (let i = 0; i < options.iterations; i++) {
                if (!suppressLogs) {
                    originalConsoleLog(`\n--- Iteration ${i + 1}/${options.iterations} ---`);
                }
                const { result } = await suite.runAndRecord(params);
                iterationResults.push(result);
            }
        } finally {
            await globalThis.__benchmarkTeardown?.();
        }

        const totals = iterationResults.map((r) => r.total);
        const report = {
            name: connector.name,
            version: connector.version,
            appId: connector.appId,
            bundle: bundlePath,
            config: {
                iterationCount: options.iterations,
                subIterationCount: options.subIterations,
                warmupBeforeSync: options.warmupBeforeSync,
                waitBeforeSync: options.waitBeforeSync,
            },
            total: summarizeNumbers(totals),
            steps: aggregateSteps(iterationResults.map((r) => r.steps)),
            iterations: iterationResults,
        };

        if (options.json) {
            originalConsoleLog(JSON.stringify(report, null, 2));
        } else {
            originalConsoleLog(`\n${formatSummaryText(report)}`);
        }
    } catch (error) {
        const message = error?.stack ?? error?.message ?? String(error);
        failureMessage = `Benchmark failed: ${message}`;
    } finally {
        globalThis.onerror = previousOnError;
        restoreConsole();
    }

    if (failureMessage !== null) {
        fail(failureMessage);
    }
}

if (typeof globalThis.d8 !== "undefined") {
    await main();
}
