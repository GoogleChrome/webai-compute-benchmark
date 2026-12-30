# XNNPACK Wasm Subgraph & Kernel Benchmarks (`gemm`, `transformer`, `mobilenet`)

## Overview

The **XNNPACK** benchmarks (`Experimental-XNNPACK-*-wasm`) measure single-threaded WebAssembly SIMD and Relaxed SIMD compute performance using [`XNNPACK`](https://github.com/google/XNNPACK) ([`fb58f191`](https://github.com/google/XNNPACK/tree/fb58f1917f8ca5599896a28c49b66dcdd4e575e9)), the high-performance CPU neural network operator library that underpins LiteRT (TensorFlow Lite), MediaPipe, and other local on-device AI frameworks.

Rather than wrapping a full browser ML framework with JS/model-loading overhead, this suite compiles XNNPACK's C/C++ subgraph runtime and production Wasm microkernels (`libXNNPACK.a` + `libxnnpack-microkernels-prod.a`) with Emscripten using Wasm SIMD, Wasm Relaxed SIMD, and AVX-256 revectorization microkernels enabled (`-O3 -msimd128 -mrelaxed-simd`, `XNNPACK_ENABLE_WASM_REVECTORIZE=ON`, `XNNPACK_ENABLE_WASMRELAXEDSIMDFP16=OFF`). FP16 Wasm SIMD is intentionally disabled by default because engines do not enable the Wasm FP16 proposal by default.

---

## Why Track XNNPACK in WebAI Compute Benchmark?

Larger end-to-end workloads (Transformers.js, LiteRT.js) mix framework orchestration, tokenization, and tensor marshaling with compute kernels, making them noisy targets for Wasm engine optimizations. XNNPACK isolates the **exact production C/Wasm microkernels** executed inside LiteRT and MediaPipe on the web, specifically targeting key Wasm engine codegen optimizations:

- **Wasm Relaxed SIMD VNNI (`i32x4.relaxed_dot_i8x16_i7x16_add`):** Exercised by dynamically quantized INT8 (`qd8-qc8w`) and statically quantized INT8 (`qs8`) GEMM and IGEMM kernels (`wasmsdot` / `wasmusdot`), which lower to AVX-VNNI / AVX-512 VNNI on x86 and `sdot` / `usdot` on ARM.
- **Wasm Relaxed SIMD FMA (`f32x4.relaxed_madd`):** Exercised across FP32 GEMM/IGEMM, FP32 depthwise convolutions, and Softmax polynomial `exp` (`raddstoreexpminusmax`).
- **Wasm Relaxed SIMD Clamping (`f32x4.relaxed_min` / `f32x4.relaxed_max`):** Exercised in fused ReLU6 / minmax epilogues across CNN and GEMM kernels.
- **x86-64 AVX-256 Revectorization (`XNNPACK_ENABLE_WASM_REVECTORIZE=ON`):** XNNPACK dispatches wider `1x16` / `4x16` FP32 and `1x16c4` / `4x16c4` INT8 VNNI microkernels on x86 specifically structured for V8's 128-bit → 256-bit revectorizer (EVEX/AVX2).
- **4-Bit LLM Weight Unpacking & Dot Product (`qd8-qc4w`):** Exercised by linear layers with dynamically quantized INT8 activations and channelwise 4-bit weights (`wasmsimd_dot16x2_ld64`), matching the core inner loop of 4-bit local LLMs (e.g. Gemma, Qwen).

---

## How Measurement & Scoring Work

1. **Precompilation & Isolated Per-Sub-Benchmark Instances:**
   `xnnpack-bench.wasm` is compiled once during `init()` outside the measured region. Each sub-benchmark runs in a fresh Wasm instance so packed weight buffers and intermediate workspaces are cleanly reclaimed between runs.

2. **Untimed Setup & Warm-Up:**
   Subgraph construction, deterministic weight/input initialization (fixed PRNG seed), weight packing (`xnn_create_runtime_v4`), `xnn_reshape_runtime`, `xnn_setup_runtime_v2`, and untimed warm-up invocations (at least 2 warm-ups and ≥ 100 ms for GEMM/MobileNet; at least 1 warm-up and ≥ 100 ms for Transformer) run outside the timed region so Liftoff → TurboFan tier-up and CPU caches are warm before timing begins.

3. **Timed Inference Loop & Output Checksum:**
   The harness times only `xnn_invoke_runtime()` over repeated inferences (at least 3 iterations and ≥ 80 ms per run for GEMM/MobileNet; ≥ 2 iterations for Transformer) and computes the mean latency per inference in **milliseconds (`ms`)**. Every run checks `xnn_status_success` on each invocation, verifies finite FP32 outputs on the GEMM suite, and folds output bytes into an FNV-1a checksum to prevent dead-code elimination.

4. **Aggregation:**
   Within each sub-iteration (`sub-iter-1` .. `sub-iter-N`), each top-level suite summarizes its sub-benchmarks using their **geometric mean** so faster memory-bound decode or INT8 sub-benchmarks are weighted equally alongside slower FP32 or prefill sub-benchmarks.

---

## Top-Level Benchmarks & Sub-Benchmarks

### 1. `Experimental-XNNPACK-GEMM-wasm` — _LLM Linear Layers (Decode GEMV & Prefill GEMM)_

Isolates XNNPACK's `xnn_define_fully_connected` operator (with dynamic FP32 → `qdint8` activation quantization for quantized variants) across **6 sub-benchmarks** pairing single-token autoregressive decode (`M = 1`, `K = 2048`, `N = 4096`) with batched prompt prefill (`M = 128`, `K = 2048`, `N = 2048`):

- **`fp32-decode` / `fp32-prefill`:** FP32 activations × FP32 weights → FP32. Exercises `f32_gemm` (`1x16` / `4x16` relaxed FMA + AVX-256 revectorized on x86; `1x8` / `6x8` relaxed FMA on ARM). Decode is linear-memory-bandwidth bound (32 MB weight matrix); prefill is compute-bound FMA throughput.
- **`qd8-qc8w-decode` / `qd8-qc8w-prefill`:** Dynamic FP32 → `qdint8` activation quantization (`xnn_unary_convert`) followed by INT8 × channelwise INT8 GEMM (`qd8_f32_qc8w_gemm`). Exercises Wasm Relaxed SIMD VNNI (`1x16c4` / `4x16c4` `wasmsdot` / `wasmusdot` with revectorization).
- **`qd8-qc4w-decode` / `qd8-qc4w-prefill`:** Dynamic FP32 → `qdint8` activation quantization followed by INT8 × channelwise 4-bit weight GEMM (`qd8_f32_qc4w_gemm`, `1x4c8` / `4x4c8` `wasmsimd_dot16x2_ld64`), stressing packed 4-bit nibble unpacking and `i32x4.dot_i16x8_s`.

---

### 2. `Experimental-XNNPACK-Transformer-wasm` — _Gemma3-1B Transformer Block Subgraph_

Runs upstream XNNPACK's Gemma3-like Transformer block (`bench/subgraph/qd8-transformer.cc` and `fp32-transformer.cc`) at Gemma3-1B dimensions (`T = 128`, `D = 1152`, `N = 4` heads, `H = 256` head dim, `F = 6912` MLP hidden dim):

- **`qd8-transformer-block`:** Dynamically quantized INT8 weights/activations for Q/K/V, output, and GeGLU MLP projections (`qd8_f32_qc8w_gemm`), combined with FP32 **RMSNorm** (`square`, `reduce_mean`, `sqrt`, `divide`, `multiply`), **Multi-Head Self-Attention** (4D/5D `x32_transposec`, `batch_matrix_multiply`, and fused **`softmax`** via `f32_raddstoreexpminusmax` relaxed FMA polynomial `exp`), and **`gelu`** (`f32_vapproxgelu` SIMD rational approximation).
- **`fp32-transformer-block`:** Full FP32 version of the same Transformer block, exercising FP32 GEMM/BMM revectorized FMA throughput, attention Softmax, RMSNorm, GELU, and larger activation/weight memory traffic (~60 MB peak).

---

### 3. `Experimental-XNNPACK-MobileNet-wasm` — _Vision CNN Subgraphs (FP32 & QS8)_

Runs upstream XNNPACK's built-in MobileNet vision models (`bench/subgraph/fp32-mobilenet-v2.cc`, `fp32-mobilenet-v3-large.cc`, `qs8-mobilenet-v2.cc`), covering the convolutional and quantized vision operator mix used in MediaPipe and LiteRT vision tasks:

- **`fp32-mobilenet-v2`:** FP32 inverted-residual CNN (`224 x 224 x 3`) exercising `f32_igemm` / `f32_gemm` (relaxed FMA + revectorized `4x16`), `3 x 3` FP32 depthwise convolutions (`f32_dwconv` `9p8c__wasmrelaxedsimd_fma`), fused ReLU6 relaxed clamping, residual additions, and global average pooling.
- **`fp32-mobilenet-v3-large`:** Modern mobile vision backbone adding `5 x 5` depthwise convolutions (`25p8c__wasmrelaxedsimd_fma`), Squeeze-and-Excitation channel-attention blocks, and `HardSwish` / `HardSigmoid` activations.
- **`qs8-mobilenet-v2`:** End-to-end statically quantized INT8 MobileNetV2 exercising `qs8_qc8w_gemm` / `qs8_qc8w_igemm` (relaxed SIMD VNNI `4x16c4__wasmsdot_u2` / `wasmusdot_u2`), `qs8_qc8w_dwconv` (`9p16c__wasmsimd_mul16_add16`), and INT8 requantization/addition.
