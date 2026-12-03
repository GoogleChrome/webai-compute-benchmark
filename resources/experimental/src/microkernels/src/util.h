// Copyright 2026 Google LLC
//
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file or at
// https://developers.google.com/open-source/licenses/bsd
//
// Adapted from wasm-perf/benchmarks/microkernels/src/util.h:
// SPDX-FileCopyrightText: Copyright 2026 Arm Limited and/or its affiliates <open-source-office@arm.com>
// SPDX-License-Identifier: BSD-3-Clause

#ifndef _UTIL_H_
#define _UTIL_H_

#include <ctime>

struct Result {
  double vector_msec = 0.0;
  double scalar_msec = 0.0;
  bool success = false;
};

struct Timer {
  Timer() {
    clock_gettime(CLOCK_MONOTONIC, &start);
  }
  double end() {
    clock_gettime(CLOCK_MONOTONIC, &stop);
    double secs  = stop.tv_sec - start.tv_sec;
    double msecs = (stop.tv_nsec - start.tv_nsec) / 1.0e6;
    return msecs + secs*1000;
  }
  struct timespec start, stop;
};

// https://stackoverflow.com/questions/26237419/faster-than-rand
static unsigned int g_seed;

// Used to seed the generator.
inline void fast_srand(int seed) {
  g_seed = seed;
}

// Compute a pseudorandom integer.
// The low bits of a power-of-two-modulus LCG have short periods (bit k repeats
// every 2^(k+1) steps), so narrow integer casts of the raw state (e.g. int8_t)
// would repeat every 256 elements. Fold the higher-quality upper bits into the
// low bits so narrow inputs do not form short periodic patterns.
inline int fast_rand(void) {
  g_seed = 214013u * g_seed + 2531011u;
  return static_cast<int>(g_seed ^ (g_seed >> 16));
}

#endif // _UTIL_H_
