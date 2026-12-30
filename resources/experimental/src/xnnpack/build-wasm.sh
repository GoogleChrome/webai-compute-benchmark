#!/bin/bash
# Copyright 2026 Google LLC
#
# Use of this source code is governed by a BSD-style
# license that can be found in the LICENSE file or at
# https://developers.google.com/open-source/licenses/bsd

set -euo pipefail
# Deterministic glob/sort order so rebuilds are reproducible across machines.
export LC_ALL=C

XNNPACK_BENCH_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" >/dev/null 2>&1 && pwd )"
HARNESS_SRC="$XNNPACK_BENCH_DIR/src"
OUT_DIR="$XNNPACK_BENCH_DIR/build"

CXX="${CXX:-em++}"
for cmd in "$CXX" emcmake cmake curl tar; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: $cmd not found. Please activate emsdk (em++/emcmake) and install cmake, curl, and tar." >&2
    exit 1
  fi
done
EMCC_VERSION="$("$CXX" --version | head -n 1)"
CMAKE_VERSION="$(cmake --version | head -n 1)"

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

BUILD_DIR="$WORK_DIR/xnnpack-build"
# Build into a staging directory and only replace the checked-in output once
# everything succeeded, so a failed build never leaves src/xnnpack/build/ empty.
STAGE_DIR="$WORK_DIR/out"

XNNPACK_COMMIT="fb58f1917f8ca5599896a28c49b66dcdd4e575e9"

if [[ -n "${XNNPACK_SRC_DIR:-}" ]]; then
  XNNPACK_SRC="$XNNPACK_SRC_DIR"
  echo "[xnnpack] Using local XNNPACK source at $XNNPACK_SRC..."
else
  XNNPACK_SRC="$WORK_DIR/XNNPACK"
  echo "[xnnpack] Downloading XNNPACK source ($XNNPACK_COMMIT)..."
  mkdir -p "$XNNPACK_SRC"
  curl -LSsf "https://github.com/google/XNNPACK/archive/$XNNPACK_COMMIT.tar.gz" \
    | tar --strip-components=1 -xz -C "$XNNPACK_SRC"
fi

# Wasm SIMD + Relaxed SIMD target features matching the other compute-kernel
# workloads. FP16 Wasm experiment is intentionally disabled by default because
# engines do not enable FP16 Wasm SIMD by default.
DEFAULT_CFLAGS=(
  -O3
  -fno-exceptions
  -mbulk-memory
  -mextended-const
  -mmultivalue
  -mmutable-globals
  -mnontrapping-fptoint
  -mrelaxed-simd
  -msign-ext
  -msimd128
)
if [[ -n "${CFLAGS:-}" ]]; then
  read -r -a CFLAGS_ARR <<< "$CFLAGS"
else
  CFLAGS_ARR=("${DEFAULT_CFLAGS[@]}")
fi

# Strip temporary build paths from embedded __FILE__ strings so rebuilding
# produces reproducible binaries.
PREFIX_MAP_FLAGS=(
  -ffile-prefix-map="$XNNPACK_SRC"=xnnpack
  -ffile-prefix-map="$BUILD_DIR"=xnnpack-build
  -ffile-prefix-map="$HARNESS_SRC"=xnnpack-bench
)

EM_LDFLAGS=(
  -sENVIRONMENT=web
  -sMODULARIZE=1
  -sEXPORT_ES6=1
  -sFILESYSTEM=0
  -sEXIT_RUNTIME=1
  -sALLOW_MEMORY_GROWTH=1
  -sINITIAL_MEMORY=32MB
  -sMAXIMUM_MEMORY=2GB
)

COMPILE_FLAGS="${CFLAGS_ARR[*]} ${PREFIX_MAP_FLAGS[*]}"

CPUINFO_SRC="$BUILD_DIR/cpuinfo-source"
FXDIV_SRC="$BUILD_DIR/FXdiv-source"
PTHREADPOOL_SRC="$BUILD_DIR/pthreadpool-source"
CMAKE_EXTRA_ARGS=()
if [[ -n "${XNNPACK_DEPS_DIR:-}" ]]; then
  if [[ -d "$XNNPACK_DEPS_DIR/cpuinfo-source" ]]; then
    CPUINFO_SRC="$XNNPACK_DEPS_DIR/cpuinfo-source"
    CMAKE_EXTRA_ARGS+=(-DCPUINFO_SOURCE_DIR="$CPUINFO_SRC")
  fi
  if [[ -d "$XNNPACK_DEPS_DIR/FXdiv-source" ]]; then
    FXDIV_SRC="$XNNPACK_DEPS_DIR/FXdiv-source"
    CMAKE_EXTRA_ARGS+=(-DFXDIV_SOURCE_DIR="$FXDIV_SRC")
  fi
  if [[ -d "$XNNPACK_DEPS_DIR/pthreadpool-source" ]]; then
    PTHREADPOOL_SRC="$XNNPACK_DEPS_DIR/pthreadpool-source"
    CMAKE_EXTRA_ARGS+=(-DPTHREADPOOL_SOURCE_DIR="$PTHREADPOOL_SRC")
  fi
fi
if command -v ninja >/dev/null 2>&1; then
  CMAKE_EXTRA_ARGS+=(-G Ninja)
fi

# Build only the XNNPACK static library + production microkernels via CMake.
# Tests, GoogleBenchmark, and non-prod microkernels are disabled so the build
# is fast and our standalone browser driver controls Emscripten link flags.
echo "[xnnpack] Configuring XNNPACK with Emscripten..."
emcmake cmake \
  -B "$BUILD_DIR" \
  -S "$XNNPACK_SRC" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_C_FLAGS="$COMPILE_FLAGS" \
  -DCMAKE_CXX_FLAGS="$COMPILE_FLAGS" \
  -DXNNPACK_LIBRARY_TYPE=static \
  -DXNNPACK_BUILD_LIBRARY=ON \
  -DXNNPACK_BUILD_ALL_MICROKERNELS=OFF \
  -DXNNPACK_BUILD_BENCHMARKS=OFF \
  -DXNNPACK_BUILD_TESTS=OFF \
  -DXNNPACK_ENABLE_WASMSIMD=ON \
  -DXNNPACK_ENABLE_WASMRELAXEDSIMD=ON \
  -DXNNPACK_ENABLE_WASM_REVECTORIZE=ON \
  -DXNNPACK_ENABLE_WASMRELAXEDSIMDFP16=OFF \
  "${CMAKE_EXTRA_ARGS[@]}"

echo "[xnnpack] Building XNNPACK library with $EMCC_VERSION..."
cmake --build "$BUILD_DIR" --target XNNPACK --parallel

# Upstream subgraph model builders compiled without GoogleTest via the local
# deterministic ReplicableRandomDevice shim in src/shim/.
MODEL_SRCS=(
  "$XNNPACK_SRC/bench/subgraph/fp32-mobilenet-v2.cc"
  "$XNNPACK_SRC/bench/subgraph/fp32-mobilenet-v3-large.cc"
  "$XNNPACK_SRC/bench/subgraph/qs8-mobilenet-v2.cc"
  "$XNNPACK_SRC/bench/subgraph/fp32-transformer.cc"
  "$XNNPACK_SRC/bench/subgraph/qd8-transformer.cc"
)

PTHREADPOOL_INC="$PTHREADPOOL_SRC/include"

mkdir -p "$STAGE_DIR"

echo "[xnnpack] Compiling and linking xnnpack-bench.mjs + xnnpack-bench.wasm..."
"$CXX" -std=c++17 "${CFLAGS_ARR[@]}" "${PREFIX_MAP_FLAGS[@]}" "${EM_LDFLAGS[@]}" \
  -I "$HARNESS_SRC/shim" \
  -I "$XNNPACK_SRC" \
  -I "$XNNPACK_SRC/include" \
  -I "$PTHREADPOOL_INC" \
  "$HARNESS_SRC/main.cc" \
  "${MODEL_SRCS[@]}" \
  "$BUILD_DIR/libXNNPACK.a" \
  "$BUILD_DIR/libxnnpack-microkernels-prod.a" \
  "$BUILD_DIR/pthreadpool/libpthreadpool.a" \
  "$BUILD_DIR/cpuinfo/libcpuinfo.a" \
  -o "$STAGE_DIR/xnnpack-bench.mjs"

{
  cat "$XNNPACK_SRC/LICENSE"
  for dep_entry in \
    "pthreadpool:$PTHREADPOOL_SRC/LICENSE" \
    "cpuinfo:$CPUINFO_SRC/LICENSE" \
    "FXdiv:$FXDIV_SRC/LICENSE"; do
    dep_name="${dep_entry%%:*}"
    dep_license="${dep_entry#*:}"
    if [[ ! -f "$dep_license" ]]; then
      echo "Error: Expected license file for $dep_name not found at $dep_license" >&2
      exit 1
    fi
    printf '\n================================================================================\n'
    printf 'Statically linked dependency: %s\n' "$dep_name"
    printf '================================================================================\n\n'
    cat "$dep_license"
  done
} > "$STAGE_DIR/LICENSE"

cat > "$STAGE_DIR/README.md" <<EOF
# XNNPACK Subgraph & Kernel Benchmark (Wasm)

Auto-generated by \`resources/experimental/build-wasm-workloads.sh\`. Do not edit manually.

The files in this directory are checked in so that Emscripten and CMake are not
required to build or deploy the benchmark. To refresh them, activate emsdk,
install CMake, and run:

\`\`\`bash
resources/experimental/build-wasm-workloads.sh xnnpack
\`\`\`

- Source: [XNNPACK](https://github.com/google/XNNPACK) ([\`$XNNPACK_COMMIT\`](https://github.com/google/XNNPACK/tree/$XNNPACK_COMMIT)) + harness in \`resources/experimental/src/xnnpack/src/\`
- Compiler: \`$EMCC_VERSION\`
- CMake: \`$CMAKE_VERSION\`
- XNNPACK flags: \`WASMSIMD=ON\`, \`WASMRELAXEDSIMD=ON\`, \`WASM_REVECTORIZE=ON\`, \`WASMRELAXEDSIMDFP16=OFF\`
- CFLAGS: \`${CFLAGS_ARR[*]}\`
- LDFLAGS: \`${EM_LDFLAGS[*]}\`
EOF

rm -rf "$OUT_DIR"
mv "$STAGE_DIR" "$OUT_DIR"

echo "[xnnpack] Successfully built XNNPACK Wasm module in $OUT_DIR"
