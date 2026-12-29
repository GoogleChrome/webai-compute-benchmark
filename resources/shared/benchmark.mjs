/* eslint-disable no-case-declarations */
import { StepRunner, AsyncStepRunner } from "./step-runner.mjs";
import { Params, params as moduleParams } from "./params.mjs";

/**
 * BenchmarkStep
 *
 * A single test step, with a common interface to interact with.
 */
export class BenchmarkStep {
    constructor(name, run, { measureAsync = true } = {}) {
        this.name = name;
        this.run = run;
        this.measureAsync = measureAsync;
    }

    async runAndRecord(params, suite, callback) {
        const testRunner = new StepRunner(null, null, params, suite, this, callback);
        const result = await testRunner.runStep();
        return result;
    }
}

export class AsyncBenchmarkStep extends BenchmarkStep {
    async runAndRecord(params, suite, callback) {
        const testRunner = new AsyncStepRunner(null, null, params, suite, this, callback);
        const result = await testRunner.runStep();
        return result;
    }
}

/**
 * BenchmarkSuite
 *
 * A single test suite that contains one or more test steps.
 */
export class BenchmarkSuite {
    constructor(name, steps, type = "sync") {
        this.name = name;
        this.steps = steps;
        this.type = type;
    }

    record(step, syncTime, asyncTime) {
        let total = syncTime;
        const tests = {};
        if (step.measureAsync) {
            total += asyncTime;
            tests.Async = asyncTime;
            tests.Sync = syncTime;
        }
        const results = {
            tests,
            total: total,
        };
        return results;
    }

    async runAndRecord(params) {
        const measuredValues = {
            steps: {},
            prepare: 0,
            total: 0,
        };
        const suiteStartLabel = `suite-${this.name}-start`;
        const suiteEndLabel = `suite-${this.name}-end`;

        if (typeof performance.mark === "function") {
            performance.mark(suiteStartLabel);
        }

        for (const step of this.steps) {
            const response = await step.runAndRecord(params, this, this.record);
            const result = response.result ?? response;
            measuredValues.steps[step.name] = result;
            measuredValues.total += result.total;
        }

        if (typeof performance.mark === "function") {
            performance.mark(suiteEndLabel);
        }
        if (typeof performance.measure === "function") {
            performance.measure(`suite-${this.name}`, suiteStartLabel, suiteEndLabel);
        }

        return {
            type: "suite-steps-complete",
            status: "success",
            result: measuredValues,
            suiteName: this.name,
        };
    }
}

export class AsyncBenchmarkSuite extends BenchmarkSuite {
    constructor(name, tests) {
        super(name, tests, "async");
    }
}

/**
 *  **********************************************************************
 * BenchmarkConnector
 *
 * postMessage is used to communicate between app and benchmark.
 * When the app is ready, an 'app-ready' message is sent to signal that the app can receive instructions.
 *
 * A prepare script within the apps appends window.name and window.version from the package.json file.
 * The appId is build by appending name-version
 * It's used as an additional safe-guard to ensure the correct app responds to a message.
 *************************************************************************/
export class BenchmarkConnector {
    constructor(suites, name, version) {
        this.suites = suites;
        this.name = name;
        this.version = version;

        if (!name || !version) {
            console.warn("No name or version supplied, to create a unique appId");
        }

        this.appId = name && version ? `${name}-${version}` : -1;
        this.onMessage = this.onMessage.bind(this);
    }

    async onMessage(event) {
        if (event.data.id !== this.appId || event.data.key !== "benchmark-connector") {
            return;
        }

        switch (event.data.type) {
            case "benchmark-suite":
                const params = new Params(new URLSearchParams(window.location.search));
                const suite = this.suites[event.data.name];
                if (!suite) {
                    console.error(`Suite with the name of "${event.data.name}" not found!`);
                }
                const { result } = await suite.runAndRecord(params);
                this.sendMessage({ type: "suite-complete", status: "success", appId: this.appId, result });
                this.disconnect();
                break;
            default:
                console.error(`Message data type not supported: ${event.data.type}`);
        }
    }

    sendMessage(message) {
        window.top.postMessage(message, "*");
    }

    connect() {
        if (typeof window === "undefined") {
            if (typeof globalThis.__benchmarkHost?.onConnect === "function") {
                return globalThis.__benchmarkHost.onConnect(this, moduleParams);
            }
            return this._runHeadless();
        }

        window.addEventListener("message", this.onMessage);
        this.sendMessage({ type: "app-ready", status: "success", appId: this.appId });

        if (window.top === window) {
            window.addEventListener("message", (event) => {
                if (event.data && (event.data.appId === this.appId || event.data.id === this.appId)) {
                    console.log(event.data);
                }
            });

            console.log("Running in individual mode. Automatically starting benchmark...");
            // Trigger the run
            window.postMessage(
                {
                    id: this.appId,
                    key: "benchmark-connector",
                    type: "benchmark-suite",
                    name: "default",
                },
                "*"
            );
        }
        return undefined;
    }

    async _runHeadless(suiteName = "default") {
        const suite = this.suites[suiteName];
        if (!suite) {
            throw new Error(`Suite with the name of "${suiteName}" not found!`);
        }
        const results = [];
        for (let i = 0; i < moduleParams.iterationCount; i++) {
            const { result } = await suite.runAndRecord(moduleParams);
            results.push(result);
        }
        console.log(JSON.stringify({ appId: this.appId, name: this.name, version: this.version, iterations: results }, null, 2));
        return results;
    }

    disconnect() {
        window.removeEventListener("message", this.onMessage);
    }
}
