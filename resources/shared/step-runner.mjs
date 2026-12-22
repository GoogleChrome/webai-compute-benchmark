import { STEP_INVOKER_LOOKUP } from "./step-invoker.mjs";

function markTime(label) {
    if (typeof performance.mark === "function") {
        const mark = performance.mark(label);
        if (mark && typeof mark.startTime === "number") {
            return mark.startTime;
        }
    }
    return performance.now();
}

function measureRange(name, startLabel, endLabel) {
    if (typeof performance.measure === "function") {
        performance.measure(name, startLabel, endLabel);
    }
}

export class StepRunner {
    #page;
    #params;
    #suite;
    #step;
    #callback;
    #type;

    constructor(frame, page, params, suite, step, callback, type) {
        this.#suite = suite;
        this.#step = step;
        this.#params = params;
        this.#callback = callback;
        this.#page = page;
        this.#type = type;
    }

    get page() {
        return this.#page;
    }

    get step() {
        return this.#step;
    }

    _runSyncStep(test, page) {
        test.run(page);
    }

    async runStep() {
        // Prepare all mark labels outside the measuring loop.
        const suiteName = this.#suite.name;
        const stepName = this.#step.name;
        const syncStartLabel = `${suiteName}.${stepName}-start`;
        const syncEndLabel = `${suiteName}.${stepName}-sync-end`;
        const asyncEndLabel = `${suiteName}.${stepName}-async-end`;

        let syncTime;
        let asyncStartTime;
        let asyncTime;

        const runSync = async () => {
            if (this.#params.warmupBeforeSync) {
                markTime("warmup-start");
                const startTime = performance.now();
                // Infinite loop for the specified ms.
                while (performance.now() - startTime < this.#params.warmupBeforeSync) {
                    continue;
                }
                markTime("warmup-end");
            }
            markTime(syncStartLabel);
            const syncStartTime = performance.now();

            if (this.#type === "async") {
                await this._runSyncStep(this.step, this.page);
            } else {
                this._runSyncStep(this.step, this.page);
            }

            const syncEndTime = markTime(syncEndLabel);

            syncTime = syncEndTime - syncStartTime;
            asyncStartTime = syncEndTime;
        };
        const measureAsync = () => {
            // Some browsers don't immediately update the layout for paint.
            // Force the layout here to ensure we're measuring the layout time.
            // FIXME: This seems to be broken when building the TodoMVC workload from sources.
            // Compare the rebuilt dist/ output with the scripts in resources/shared/*.mjs.
            this.page?.layout();

            const asyncEndTime = performance.now();
            markTime(asyncEndLabel);

            asyncTime = asyncEndTime - asyncStartTime;

            if (this.#params.warmupBeforeSync) {
                measureRange("warmup", "warmup-start", "warmup-end");
            }
            measureRange(`${suiteName}.${stepName}-sync`, syncStartLabel, syncEndLabel);
            measureRange(`${suiteName}.${stepName}-async`, syncEndLabel, asyncEndLabel);
        };

        const report = () => this.#callback(this.#step, syncTime, asyncTime);
        const invokerType = this.invokerType;
        const invokerClass = STEP_INVOKER_LOOKUP[invokerType];
        const invoker = new invokerClass(runSync, measureAsync, report, this.#params);

        return invoker.start();
    }

    get invokerType() {
        if (this.#params.measurementMethod === "direct" || typeof window === "undefined") {
            return "direct";
        }
        if (this.#suite.type === "async") {
            return "async";
        }
        return this.#params.measurementMethod;
    }
}

export class AsyncStepRunner extends StepRunner {
    constructor(frame, page, params, suite, step, callback, type) {
        super(frame, page, params, suite, step, callback, (type = "async"));
    }

    async _runSyncStep(test, page) {
        await test.run(page);
    }
}

export const STEP_RUNNER_LOOKUP = Object.freeze({
    __proto__: null,
    default: StepRunner,
    async: AsyncStepRunner,
});
