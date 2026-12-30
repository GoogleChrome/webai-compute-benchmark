// Copyright 2026 Google LLC
//
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file or at
// https://developers.google.com/open-source/licenses/bsd
//
// Standalone WebAssembly benchmark driver for XNNPACK subgraphs and kernels.
// Runs a single named benchmark per invocation with untimed warm-up followed by
// a timed inference loop, excluding subgraph construction, weight packing, and
// buffer setup from the measured time.

#include <algorithm>
#include <array>
#include <cctype>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <iostream>
#include <limits>
#include <memory>
#include <random>
#include <string>
#include <string_view>
#include <vector>

#include "bench/subgraph/models.h"
#include "include/xnnpack.h"
#include "src/xnnpack/datatype.h"
#include "src/xnnpack/hardware-config.h"
#include "src/xnnpack/subgraph.h"
#include "test/replicable_random_device.h"
#include <pthreadpool.h>

namespace models {

xnn_subgraph_t QD8TransformerBlock(size_t batch_size, size_t sequence_length,
                                   size_t embedding_dim, size_t num_heads,
                                   size_t head_dim, size_t hidden_dim);
xnn_subgraph_t FP32TransformerBlock(size_t batch_size, size_t sequence_length,
                                    size_t embedding_dim, size_t num_heads,
                                    size_t head_dim, size_t hidden_dim);

}  // namespace models

namespace {

using Clock = std::chrono::steady_clock;

size_t PadExtraBytes(size_t count, size_t elem_size) {
  const size_t extra_elems = (XNN_EXTRA_BYTES + elem_size - 1) / elem_size;
  return count + extra_elems;
}

struct OwnedWeights {
  std::vector<float> f32_weights;
  std::vector<int8_t> i8_weights;
  std::vector<uint8_t> u8_weights;
  std::vector<float> scales;
};

enum class GemmPrecision {
  kFP32,
  kQD8QC8W,
  kQD8QC4W,
};

// Builds a single linear-layer subgraph (`[1, m, k] x [n, k]^T -> [1, m, n]`)
// matching how LiteRT / local LLM frameworks invoke XNNPACK's production GEMM
// and GEMV microkernels:
//   - kFP32:    FP32 activations x FP32 weights -> FP32
//   - kQD8QC8W: FP32 -> dynamic INT8 (qdint8) x channelwise INT8 weights -> FP32
//   - kQD8QC4W: FP32 -> dynamic INT8 (qdint8) x channelwise INT4 weights -> FP32
xnn_subgraph_t BuildFullyConnectedSubgraph(GemmPrecision precision, size_t m,
                                           size_t k, size_t n,
                                           OwnedWeights& weights) {
  xnn_subgraph_t raw_subgraph = nullptr;
  if (xnn_create_subgraph(/*num_external_values=*/2, /*flags=*/0,
                          &raw_subgraph) != xnn_status_success) {
    std::cerr << "Failed to create fully-connected subgraph\n";
    return nullptr;
  }
  std::unique_ptr<xnn_subgraph, decltype(&xnn_delete_subgraph)> subgraph(
      raw_subgraph, xnn_delete_subgraph);

  const std::array<size_t, 3> dims_in = {{1, m, k}};
  const std::array<size_t, 2> dims_w = {{n, k}};
  const std::array<size_t, 3> dims_out = {{1, m, n}};

  uint32_t input_id = XNN_INVALID_VALUE_ID;
  if (xnn_define_tensor_value(subgraph.get(), xnn_datatype_fp32, dims_in.size(),
                              dims_in.data(), /*data=*/nullptr,
                              /*external_id=*/0, XNN_VALUE_FLAG_EXTERNAL_INPUT,
                              &input_id) != xnn_status_success) {
    std::cerr << "Failed to define input tensor\n";
    return nullptr;
  }

  uint32_t output_id = XNN_INVALID_VALUE_ID;
  if (xnn_define_tensor_value(
          subgraph.get(), xnn_datatype_fp32, dims_out.size(), dims_out.data(),
          /*data=*/nullptr, /*external_id=*/1, XNN_VALUE_FLAG_EXTERNAL_OUTPUT,
          &output_id) != xnn_status_success) {
    std::cerr << "Failed to define output tensor\n";
    return nullptr;
  }

  xnnpack::ReplicableRandomDevice rng(42);
  uint32_t weights_id = XNN_INVALID_VALUE_ID;
  uint32_t fc_input_id = input_id;

  if (precision == GemmPrecision::kFP32) {
    weights.f32_weights.resize(PadExtraBytes(k * n, sizeof(float)));
    std::uniform_real_distribution<float> dist(-0.05f, 0.05f);
    for (float& v : weights.f32_weights) {
      v = dist(rng);
    }
    if (xnn_define_tensor_value(subgraph.get(), xnn_datatype_fp32,
                                dims_w.size(), dims_w.data(),
                                weights.f32_weights.data(),
                                XNN_INVALID_VALUE_ID, /*flags=*/0,
                                &weights_id) != xnn_status_success) {
      std::cerr << "Failed to define FP32 weight tensor\n";
      return nullptr;
    }
  } else {
    // Dynamic activation quantization: FP32 -> qdint8.
    uint32_t qd8_input_id = XNN_INVALID_VALUE_ID;
    if (xnn_define_dynamically_quantized_tensor_value(
            subgraph.get(), xnn_datatype_qdint8, dims_in.size(),
            /*num_non_batch_dims=*/1, dims_in.data(), XNN_INVALID_VALUE_ID,
            /*flags=*/0, &qd8_input_id) != xnn_status_success) {
      std::cerr << "Failed to define dynamically quantized input tensor\n";
      return nullptr;
    }
    if (xnn_define_unary(subgraph.get(), xnn_unary_convert, /*params=*/nullptr,
                         input_id, qd8_input_id,
                         /*flags=*/0) != xnn_status_success) {
      std::cerr << "Failed to define dynamic quantize convert node\n";
      return nullptr;
    }
    fc_input_id = qd8_input_id;

    weights.scales.resize(n);
    std::uniform_real_distribution<float> scale_dist(0.005f, 0.02f);
    for (float& s : weights.scales) {
      s = scale_dist(rng);
    }

    if (precision == GemmPrecision::kQD8QC8W) {
      weights.i8_weights.resize(PadExtraBytes(k * n, sizeof(int8_t)));
      std::uniform_int_distribution<int> w_dist(-127, 127);
      for (int8_t& v : weights.i8_weights) {
        v = static_cast<int8_t>(w_dist(rng));
      }
      if (xnn_define_channelwise_quantized_tensor_value(
              subgraph.get(), xnn_datatype_qcint8, weights.scales.data(),
              dims_w.size(), /*channel_dim=*/0, dims_w.data(),
              weights.i8_weights.data(), XNN_INVALID_VALUE_ID, /*flags=*/0,
              &weights_id) != xnn_status_success) {
        std::cerr << "Failed to define QC8W weight tensor\n";
        return nullptr;
      }
    } else {
      // Packed 4-bit signed weights (2 nibbles per byte).
      const size_t packed_bytes = (k * n + 1) / 2;
      weights.u8_weights.resize(PadExtraBytes(packed_bytes, sizeof(uint8_t)));
      for (uint8_t& v : weights.u8_weights) {
        v = static_cast<uint8_t>(rng.NextUInt32() & 0xFFu);
      }
      if (xnn_define_channelwise_quantized_tensor_value(
              subgraph.get(), xnn_datatype_qcint4, weights.scales.data(),
              dims_w.size(), /*channel_dim=*/0, dims_w.data(),
              weights.u8_weights.data(), XNN_INVALID_VALUE_ID, /*flags=*/0,
              &weights_id) != xnn_status_success) {
        std::cerr << "Failed to define QC4W weight tensor\n";
        return nullptr;
      }
    }
  }

  if (xnn_define_fully_connected(
          subgraph.get(),
          /*output_min=*/-std::numeric_limits<float>::infinity(),
          /*output_max=*/std::numeric_limits<float>::infinity(), fc_input_id,
          weights_id, /*bias_id=*/XNN_INVALID_VALUE_ID, output_id,
          /*flags=*/0) != xnn_status_success) {
    std::cerr << "Failed to define fully-connected node\n";
    return nullptr;
  }

  return subgraph.release();
}

struct ExternalBuffer {
  uint32_t id = 0;
  uint32_t flags = 0;
  xnn_datatype type = xnn_datatype_invalid;
  size_t size_bytes = 0;
  std::unique_ptr<void, decltype(&std::free)> data{nullptr, std::free};
};

struct XnnInitGuard {
  ~XnnInitGuard() { xnn_deinitialize(); }
};

bool HasPrefix(std::string_view s, std::string_view prefix) {
  return s.size() >= prefix.size() && s.substr(0, prefix.size()) == prefix;
}

bool ParseIntValue(std::string_view raw, int min_value, int* out) {
  if (raw.empty() || std::isspace(static_cast<unsigned char>(raw.front()))) {
    return false;
  }
  const std::string str(raw);
  errno = 0;
  char* end = nullptr;
  const long parsed = std::strtol(str.c_str(), &end, 10);
  if (errno == ERANGE || end == str.c_str() || *end != '\0' ||
      parsed < min_value || parsed > std::numeric_limits<int>::max()) {
    return false;
  }
  *out = static_cast<int>(parsed);
  return true;
}

bool ParseDoubleValue(std::string_view raw, double min_value, double* out) {
  if (raw.empty() || std::isspace(static_cast<unsigned char>(raw.front()))) {
    return false;
  }
  const std::string str(raw);
  errno = 0;
  char* end = nullptr;
  const double parsed = std::strtod(str.c_str(), &end);
  if (errno == ERANGE || end == str.c_str() || *end != '\0' ||
      !std::isfinite(parsed) || parsed < min_value) {
    return false;
  }
  *out = parsed;
  return true;
}

struct BenchConfig {
  int min_warmup_iters = 2;
  double min_warmup_ms = 100.0;
  int min_iters = 3;
  double min_time_ms = 80.0;
  bool require_finite_outputs = false;
};

void PrintHardwareInfo() {
#if XNN_ARCH_WASMRELAXEDSIMD
  const struct xnn_hardware_config* hw = xnn_init_hardware_config();
  if (!hw) {
    return;
  }
  const uint64_t flags = hw->arch_flags;
  std::printf(
      "INFO hw is_x86=%d sdot=%d usdot=%d fma=%d pshufb=%d blendvps=%d\n",
      static_cast<int>(hw->is_x86),
      static_cast<int>((flags & xnn_arch_wasm_sdot) != 0),
      static_cast<int>((flags & xnn_arch_wasm_usdot) != 0),
      static_cast<int>((flags & xnn_arch_wasm_fma) != 0),
      static_cast<int>((flags & xnn_arch_wasm_pshufb) != 0),
      static_cast<int>((flags & xnn_arch_wasm_blendvps) != 0));
#elif XNN_ARCH_WASMSIMD
  const struct xnn_hardware_config* hw = xnn_init_hardware_config();
  if (hw) {
    std::printf("INFO hw is_x86=%d wasmsimd=1\n", static_cast<int>(hw->is_x86));
  }
#endif
}

int RunSubgraphBenchmark(const std::string& name,
                         const std::function<xnn_subgraph_t()>& model_factory,
                         const BenchConfig& config) {
  if (xnn_initialize(/*allocator=*/nullptr) != xnn_status_success) {
    std::cerr << "Failed to initialize XNNPACK\n";
    return 1;
  }
  const XnnInitGuard xnn_guard;

  PrintHardwareInfo();

  std::unique_ptr<xnn_subgraph, decltype(&xnn_delete_subgraph)> subgraph(
      model_factory(), xnn_delete_subgraph);
  if (!subgraph) {
    std::cerr << "Failed to build subgraph for " << name << "\n";
    return 1;
  }

  std::unique_ptr<struct pthreadpool, decltype(&pthreadpool_destroy)>
      threadpool(pthreadpool_create(/*threads_count=*/1), pthreadpool_destroy);

  xnn_runtime_t raw_runtime = nullptr;
  if (xnn_create_runtime_v4(subgraph.get(), /*weights_cache=*/nullptr,
                            /*workspace=*/nullptr, threadpool.get(),
                            /*flags=*/0, &raw_runtime) != xnn_status_success) {
    std::cerr << "Failed to create runtime for " << name << "\n";
    return 1;
  }
  std::unique_ptr<xnn_runtime, decltype(&xnn_delete_runtime)> runtime(
      raw_runtime, xnn_delete_runtime);

  if (xnn_reshape_runtime(runtime.get()) != xnn_status_success) {
    std::cerr << "Failed to reshape runtime for " << name << "\n";
    return 1;
  }

  xnnpack::ReplicableRandomDevice rng(12345);
  std::vector<ExternalBuffer> buffers;
  std::vector<xnn_external_value> external_values;
  const uint32_t num_external =
      xnn_subgraph_get_num_external_values(subgraph.get());
  for (uint32_t i = 0; i < num_external; ++i) {
    const uint32_t flags = xnn_subgraph_get_value_flags(subgraph.get(), i);
    if ((flags & (XNN_VALUE_FLAG_EXTERNAL_INPUT |
                  XNN_VALUE_FLAG_EXTERNAL_OUTPUT)) == 0) {
      continue;
    }
    size_t num_dims = 0;
    size_t dims[XNN_MAX_TENSOR_DIMS];
    if (xnn_get_external_value_shape(runtime.get(), i, &num_dims, dims) !=
        xnn_status_success) {
      std::cerr << "Failed to query external value shape\n";
      return 1;
    }
    const xnn_datatype type =
        xnn_subgraph_get_value_datatype(subgraph.get(), i);
    size_t size = xnn_datatype_size_bytes(type);
    for (size_t d = 0; d < num_dims; ++d) {
      size *= dims[d];
    }
    if (size == 0) {
      std::cerr << "Invalid external buffer size 0 for value " << i << "\n";
      return 1;
    }
    // Zero-initialize the entire allocation including XNN_EXTRA_BYTES padding
    // that XNNPACK SIMD microkernels may legally over-read.
    std::unique_ptr<void, decltype(&std::free)> data(
        std::calloc(1, size + XNN_EXTRA_BYTES), std::free);
    if (!data) {
      std::cerr << "Failed to allocate " << size << " bytes\n";
      return 1;
    }
    if (flags & XNN_VALUE_FLAG_EXTERNAL_INPUT) {
      if (type == xnn_datatype_fp32) {
        auto* f = static_cast<float*>(data.get());
        const size_t count = size / sizeof(float);
        for (size_t j = 0; j < count; ++j) {
          f[j] = rng.NextFloat() * 2.0f - 1.0f;
        }
      } else {
        auto* u8 = static_cast<uint8_t*>(data.get());
        for (size_t j = 0; j < size; ++j) {
          u8[j] = static_cast<uint8_t>(rng.NextUInt32() & 0xFFu);
        }
      }
    }
    void* raw_data = data.get();
    buffers.push_back(ExternalBuffer{i, flags, type, size, std::move(data)});
    external_values.push_back(xnn_external_value{i, raw_data});
  }

  if (xnn_setup_runtime_v2(runtime.get(), external_values.size(),
                           external_values.data()) != xnn_status_success) {
    std::cerr << "Failed to setup runtime for " << name << "\n";
    return 1;
  }

  // Untimed warm-up to settle Wasm JIT tier-up and CPU caches.
  const auto warmup_start = Clock::now();
  int warmup_iters = 0;
  while (warmup_iters < config.min_warmup_iters ||
         std::chrono::duration<double, std::milli>(Clock::now() - warmup_start)
                 .count() < config.min_warmup_ms) {
    if (xnn_invoke_runtime(runtime.get()) != xnn_status_success) {
      std::cerr << "Failed during warm-up invocation of " << name << "\n";
      return 1;
    }
    ++warmup_iters;
  }

  // Timed measurement loop.
  const auto measure_start = Clock::now();
  int iters = 0;
  double total_ms = 0.0;
  do {
    if (xnn_invoke_runtime(runtime.get()) != xnn_status_success) {
      std::cerr << "Failed during timed invocation of " << name << "\n";
      return 1;
    }
    ++iters;
    total_ms =
        std::chrono::duration<double, std::milli>(Clock::now() - measure_start)
            .count();
  } while (iters < config.min_iters || total_ms < config.min_time_ms);

  // Compute an FNV-1a checksum across output bytes (and optionally validate
  // finiteness) so results cannot be dead-code-eliminated and regressions in
  // numerical behavior are caught.
  uint64_t checksum = 14695981039346656037ULL;
  for (const ExternalBuffer& buf : buffers) {
    if ((buf.flags & XNN_VALUE_FLAG_EXTERNAL_OUTPUT) == 0) {
      continue;
    }
    if (config.require_finite_outputs && buf.type == xnn_datatype_fp32) {
      const auto* f = static_cast<const float*>(buf.data.get());
      const size_t count = buf.size_bytes / sizeof(float);
      for (size_t j = 0; j < count; ++j) {
        if (!std::isfinite(f[j])) {
          std::cerr << "Non-finite output detected in " << name << " at index "
                    << j << "\n";
          return 1;
        }
      }
    }
    const auto* bytes = static_cast<const uint8_t*>(buf.data.get());
    for (size_t j = 0; j < buf.size_bytes; ++j) {
      checksum ^= bytes[j];
      checksum *= 1099511628211ULL;
    }
  }

  const double avg_ms = total_ms / static_cast<double>(iters);
  std::printf(
      "RESULT %s avg_ms=%.6f iters=%d warmup=%d total_ms=%.3f checksum=%016llx\n",
      name.c_str(), avg_ms, iters, warmup_iters, total_ms,
      static_cast<unsigned long long>(checksum));
  std::fflush(stdout);
  return 0;
}

void PrintUsage(const char* argv0) {
  std::cerr
      << "Usage: " << argv0
      << " <benchmark> [--min-warmup-iters=N] [--min-warmup-ms=MS]"
         " [--min-iters=N] [--min-time-ms=MS]\n"
      << "Benchmarks:\n"
      << "  GEMM (Linear layers — decode M=1 & prefill M=128):\n"
      << "    fp32-decode        FP32 GEMV (M=1, K=2048, N=4096)\n"
      << "    fp32-prefill       FP32 GEMM (M=128, K=2048, N=2048)\n"
      << "    qd8-qc8w-decode    QD8 x QC8W GEMV (M=1, K=2048, N=4096)\n"
      << "    qd8-qc8w-prefill   QD8 x QC8W GEMM (M=128, K=2048, N=2048)\n"
      << "    qd8-qc4w-decode    QD8 x QC4W GEMV (M=1, K=2048, N=4096)\n"
      << "    qd8-qc4w-prefill   QD8 x QC4W GEMM (M=128, K=2048, N=2048)\n"
      << "  Transformer (Gemma3-1B block — T=128, D=1152, N=4, H=256, F=6912):\n"
      << "    qd8-transformer-block\n"
      << "    fp32-transformer-block\n"
      << "  MobileNet (Vision CNN subgraphs):\n"
      << "    fp32-mobilenet-v2\n"
      << "    fp32-mobilenet-v3-large\n"
      << "    qs8-mobilenet-v2\n";
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) {
    PrintUsage(argv[0]);
    return 1;
  }

  const std::string bench_name = argv[1];
  BenchConfig config;
  constexpr std::string_view kMinWarmupIters = "--min-warmup-iters=";
  constexpr std::string_view kMinWarmupMs = "--min-warmup-ms=";
  constexpr std::string_view kMinIters = "--min-iters=";
  constexpr std::string_view kMinTimeMs = "--min-time-ms=";
  for (int i = 2; i < argc; ++i) {
    const std::string_view arg(argv[i]);
    if (HasPrefix(arg, kMinWarmupIters)) {
      if (!ParseIntValue(arg.substr(kMinWarmupIters.size()), 0,
                         &config.min_warmup_iters)) {
        std::cerr << "Invalid value for " << arg << "\n";
        PrintUsage(argv[0]);
        return 1;
      }
    } else if (HasPrefix(arg, kMinWarmupMs)) {
      if (!ParseDoubleValue(arg.substr(kMinWarmupMs.size()), 0.0,
                            &config.min_warmup_ms)) {
        std::cerr << "Invalid value for " << arg << "\n";
        PrintUsage(argv[0]);
        return 1;
      }
    } else if (HasPrefix(arg, kMinIters)) {
      if (!ParseIntValue(arg.substr(kMinIters.size()), 1, &config.min_iters)) {
        std::cerr << "Invalid value for " << arg << "\n";
        PrintUsage(argv[0]);
        return 1;
      }
    } else if (HasPrefix(arg, kMinTimeMs)) {
      if (!ParseDoubleValue(arg.substr(kMinTimeMs.size()), 0.0,
                            &config.min_time_ms)) {
        std::cerr << "Invalid value for " << arg << "\n";
        PrintUsage(argv[0]);
        return 1;
      }
    } else {
      std::cerr << "Unknown option: " << arg << "\n";
      PrintUsage(argv[0]);
      return 1;
    }
  }

  OwnedWeights weights;

  // GEMM suite: LLM-scale linear projections (decode M=1 & prefill M=128).
  if (bench_name == "fp32-decode") {
    config.require_finite_outputs = true;
    return RunSubgraphBenchmark(
        bench_name,
        [&]() {
          return BuildFullyConnectedSubgraph(GemmPrecision::kFP32, 1, 2048,
                                             4096, weights);
        },
        config);
  }
  if (bench_name == "fp32-prefill") {
    config.require_finite_outputs = true;
    return RunSubgraphBenchmark(
        bench_name,
        [&]() {
          return BuildFullyConnectedSubgraph(GemmPrecision::kFP32, 128, 2048,
                                             2048, weights);
        },
        config);
  }
  if (bench_name == "qd8-qc8w-decode") {
    config.require_finite_outputs = true;
    return RunSubgraphBenchmark(
        bench_name,
        [&]() {
          return BuildFullyConnectedSubgraph(GemmPrecision::kQD8QC8W, 1, 2048,
                                             4096, weights);
        },
        config);
  }
  if (bench_name == "qd8-qc8w-prefill") {
    config.require_finite_outputs = true;
    return RunSubgraphBenchmark(
        bench_name,
        [&]() {
          return BuildFullyConnectedSubgraph(GemmPrecision::kQD8QC8W, 128, 2048,
                                             2048, weights);
        },
        config);
  }
  if (bench_name == "qd8-qc4w-decode") {
    config.require_finite_outputs = true;
    return RunSubgraphBenchmark(
        bench_name,
        [&]() {
          return BuildFullyConnectedSubgraph(GemmPrecision::kQD8QC4W, 1, 2048,
                                             4096, weights);
        },
        config);
  }
  if (bench_name == "qd8-qc4w-prefill") {
    config.require_finite_outputs = true;
    return RunSubgraphBenchmark(
        bench_name,
        [&]() {
          return BuildFullyConnectedSubgraph(GemmPrecision::kQD8QC4W, 128, 2048,
                                             2048, weights);
        },
        config);
  }

  // Transformer suite: Gemma3-1B block (T=128, D=1152, N=4, H=256, F=6912).
  if (bench_name == "qd8-transformer-block") {
    return RunSubgraphBenchmark(
        bench_name,
        []() {
          return models::QD8TransformerBlock(
              /*batch_size=*/1, /*sequence_length=*/128,
              /*embedding_dim=*/1152, /*num_heads=*/4, /*head_dim=*/256,
              /*hidden_dim=*/6 * 1152);
        },
        config);
  }
  if (bench_name == "fp32-transformer-block") {
    return RunSubgraphBenchmark(
        bench_name,
        []() {
          return models::FP32TransformerBlock(
              /*batch_size=*/1, /*sequence_length=*/128,
              /*embedding_dim=*/1152, /*num_heads=*/4, /*head_dim=*/256,
              /*hidden_dim=*/6 * 1152);
        },
        config);
  }

  // MobileNet suite: Vision CNN subgraphs (FP32 and QS8; FP16 disabled by
  // default).
  if (bench_name == "fp32-mobilenet-v2") {
    return RunSubgraphBenchmark(
        bench_name, []() { return models::FP32MobileNetV2(); }, config);
  }
  if (bench_name == "fp32-mobilenet-v3-large") {
    return RunSubgraphBenchmark(
        bench_name, []() { return models::FP32MobileNetV3Large(); }, config);
  }
  if (bench_name == "qs8-mobilenet-v2") {
    return RunSubgraphBenchmark(
        bench_name, []() { return models::QS8MobileNetV2(); }, config);
  }

  std::cerr << "Unknown benchmark: " << bench_name << "\n";
  PrintUsage(argv[0]);
  return 1;
}
