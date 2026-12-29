An experimental workload runner.

## Build steps

Webpack bundles all the output into the `dist` folder.

```
npm install
npm run build
```

## Running Wasm kernel benchmarks in `d8`

Single-file ES module bundles for V8's `d8` shell can be built into `dist-d8/`:

```bash
npm run build:d8
```

Then run any individual experimental Wasm kernel benchmark directly with `d8` (passing any V8 flags before `script/d8-runner.mjs`):

```bash
d8 --perf-prof --perf-prof-annotate-wasm ../../script/d8-runner.mjs -- ncnn-resnet50-int8 --iterations=3 --sub-iterations=5
```

Pass `--list` to see all available `d8` benchmark names, or `--json` for machine-readable output.

## Requirements

Node, NPM, and Git LFS are required to install dependencies, download models, and run scripts to serve a local server.

```
* Node (min version: 18.13.0)
* NPM (min version: 8.19.3)
* Git LFS
```

## Wasm workloads

Some workloads (e.g. GGML in `src/ggml/`, Meshoptimizer in `src/meshoptimizer/`, microkernels in `src/microkernels/`, NCNN in `src/ncnn/`, and Tract in `src/tract/`) are compiled from C/C++ or Rust with Emscripten. Their build output (`src/<workload>/build/`) is checked into the repository, so Emscripten, Rust, and CMake are **not** needed for `npm run build`, CI, or deployments.

To refresh the checked-in binaries (e.g. after bumping a source version or changing compiler flags), install and activate [Emscripten](https://emscripten.org/docs/getting_started/downloads.html) (`emcc` / `em++` in `PATH`), [Rust](https://rustup.rs/) (`cargo` / `rustup` in `PATH`), and [CMake](https://cmake.org/download/) (`cmake` in `PATH`, used by NCNN), then run:

```bash
./build-wasm-workloads.sh
```

(or `./build-wasm-workloads.sh <workload>` to rebuild a specific workload, or `npm run build:wasm-workloads` from the repository root) and commit the updated files under `src/<workload>/build/`.
