// Copyright 2026 Google LLC
//
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file or at
// https://developers.google.com/open-source/licenses/bsd
//
// Minimal deterministic ReplicableRandomDevice shim so upstream XNNPACK
// subgraph model builders (bench/subgraph/*.cc) can be compiled without
// pulling in GoogleTest.

#ifndef XNNPACK_TEST_REPLICABLE_RANDOM_NUMBER_GENERATOR_H_
#define XNNPACK_TEST_REPLICABLE_RANDOM_NUMBER_GENERATOR_H_

#include <cstddef>
#include <cstdint>
#include <cstring>

#include "src/xnnpack/common.h"

namespace xnnpack {

namespace internal {

class Xoshiro128Plus {
 public:
  using result_type = uint64_t;

  explicit Xoshiro128Plus(uint64_t s1 = 1) : state_{s1 ? s1 : 1, 0} {
    for (int i = 0; i < 10; ++i) {
      (*this)();
    }
  }

  uint64_t operator()() {
    uint64_t s1 = state_[0];
    uint64_t s0 = state_[1];
    uint64_t result = s0 + s1;
    state_[0] = s0;
    s1 ^= s1 << 23;
    state_[1] = s1 ^ s0 ^ (s1 >> 18) ^ (s0 >> 5);
    return result;
  }

  void discard(size_t count) {
    while (count--) {
      (*this)();
    }
  }
  static constexpr uint64_t min() { return 0; }
  static constexpr uint64_t max() { return ~uint64_t{0}; }

 private:
  uint64_t state_[2];
};

}  // namespace internal

using RandomDevice = internal::Xoshiro128Plus;

class ReplicableRandomDevice {
 public:
  using BaseRandomDevice = internal::Xoshiro128Plus;
  using result_type = BaseRandomDevice::result_type;

  // Fixed seed so every run initializes identical weights and inputs.
  explicit ReplicableRandomDevice(uint64_t seed = 1) : random_generator_(seed) {}

  result_type operator()() { return random_generator_(); }
  void discard(size_t count) { random_generator_.discard(count); }
  static constexpr result_type min() { return BaseRandomDevice::min(); }
  static constexpr result_type max() { return BaseRandomDevice::max(); }

  XNN_INLINE float NextFloat() {
    uint32_t float_as_bits = NextUInt32();
    float_as_bits = (float_as_bits >> 9) | 0x3F800000;
    float res;
    std::memcpy(&res, &float_as_bits, sizeof(float));
    return res - 1.0f;
  }

  XNN_INLINE uint32_t NextUInt32() {
    if (has_leftovers_) {
      has_leftovers_ = false;
      return leftovers_;
    }
    uint64_t bits = random_generator_();
    leftovers_ = static_cast<uint32_t>(bits >> 32);
    has_leftovers_ = true;
    return static_cast<uint32_t>(bits & 0xFFFFFFFFu);
  }

 private:
  BaseRandomDevice random_generator_;
  uint32_t leftovers_ = 0;
  bool has_leftovers_ = false;
};

}  // namespace xnnpack

#endif  // XNNPACK_TEST_REPLICABLE_RANDOM_NUMBER_GENERATOR_H_
