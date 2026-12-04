// Copyright 2026 Google LLC
//
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file or at
// https://developers.google.com/open-source/licenses/bsd
//
// Adapted from wasm-perf/benchmarks/microkernels/src/mac.h:
// SPDX-FileCopyrightText: Copyright 2026 Arm Limited and/or its affiliates <open-source-office@arm.com>
// SPDX-License-Identifier: BSD-3-Clause

#ifndef _MAC_H_
#define _MAC_H_

#include <algorithm>
#include <cmath>
#include <type_traits>

#include "util.h"

// Scalar reference loops are compiled in separate non-inlined helpers. On
// Wasm, they are also built without SIMD128/relaxed-SIMD:
// `#pragma clang loop vectorize(disable)` only disables the loop vectorizer and
// leaves LLVM's SLP vectorizer free to pack the per-channel accumulators of
// the 2D/3D/4D loops into v128 operations, which would validate SIMD code
// against SIMD code.
#ifdef __wasm__
#define SCALAR_REF_ATTR \
  [[gnu::noinline, gnu::target("no-relaxed-simd,no-simd128")]]
#else
#define SCALAR_REF_ATTR [[gnu::noinline]]
#endif

// Integers must match exactly. For floating point, SIMD reductions reassociate
// additions across lanes (and may contract multiply-adds), changing rounding
// relative to the scalar loop, so allow a 1% relative difference. With
// well-mixed fast_rand() inputs and a fixed seed, the observed maximum relative
// difference across all 1D..4D float/double channels at N = 20M is ~0.11%,
// while real bugs (zeroed results, sign flips, dropped SIMD lanes leaving
// <= 3/4 of the sum) produce relative differences >= 0.25.
template <typename T>
bool mac_equal(T vec_res, T scalar_res) {
  if constexpr (!std::is_floating_point_v<T>) {
    return vec_res == scalar_res;
  } else {
    if (!std::isfinite(vec_res) || !std::isfinite(scalar_res)) return false;
    constexpr double kRelTol = 1e-2;
    const double v = static_cast<double>(vec_res);
    const double s = static_cast<double>(scalar_res);
    return std::abs(v - s) <= kRelTol * std::max(std::abs(v), std::abs(s));
  }
}

template <typename AccTy, typename InTyA, typename InTyB>
SCALAR_REF_ATTR AccTy scalar_mac_1d(const InTyA* a, const InTyB* b,
                                    unsigned N) {
  AccTy res = 0;
  #pragma clang loop vectorize(disable)
  for (unsigned i = 0; i < N; ++i) {
    res += static_cast<AccTy>(a[i]) * static_cast<AccTy>(b[i]);
  }
  return res;
}

template <typename AccTy, typename InTyA, typename InTyB>
Result mac_1d(InTyA* a, InTyB* b, unsigned N) {

  Timer vector_timer;
  AccTy vec_res = 0;
  for (unsigned i = 0; i < N; ++i) {
    vec_res += static_cast<AccTy>(a[i]) * static_cast<AccTy>(b[i]);
  }
  double vector_time = vector_timer.end();

  Timer scalar_timer;
  AccTy scalar_res = scalar_mac_1d<AccTy>(a, b, N);
  double scalar_time = scalar_timer.end();

  return Result{vector_time, scalar_time, mac_equal(vec_res, scalar_res)};
}

template <typename AccTy, typename InTyA, typename InTyB>
bool init_and_run_mac_1d(double& total_vector_time, double& total_scalar_time,
                     unsigned N) {
  InTyA *a = new InTyA[N];
  InTyB *b = new InTyB[N];
  for (unsigned i = 0; i < N; ++i) {
    a[i] = static_cast<InTyA>(fast_rand());
    b[i] = static_cast<InTyB>(fast_rand());
  }
  Result res = mac_1d<AccTy, InTyA, InTyB>(a, b, N);
  total_vector_time += res.vector_msec;
  total_scalar_time += res.scalar_msec;
  delete[] a;
  delete[] b;
  return res.success;
}

template <typename T>
struct Vector2D {
  T x = 0;
  T y = 0;
};

template <typename AccTy, typename InTyA, typename InTyB>
SCALAR_REF_ATTR Vector2D<AccTy> scalar_mac_2d(const Vector2D<InTyA>* a,
                                              const Vector2D<InTyB>* b,
                                              unsigned N) {
  Vector2D<AccTy> res;
  #pragma clang loop vectorize(disable)
  for (unsigned i = 0; i < N; ++i) {
    res.x += static_cast<AccTy>(a[i].x) * static_cast<AccTy>(b[i].x);
    res.y += static_cast<AccTy>(a[i].y) * static_cast<AccTy>(b[i].y);
  }
  return res;
}

template <typename AccTy, typename InTyA, typename InTyB>
Result mac_2d(Vector2D<InTyA>* a, Vector2D<InTyB>* b, unsigned N) {

  Timer vector_timer;
  Vector2D<AccTy> vec_res;
  for (unsigned i = 0; i < N; ++i) {
    vec_res.x += static_cast<AccTy>(a[i].x) * static_cast<AccTy>(b[i].x);
    vec_res.y += static_cast<AccTy>(a[i].y) * static_cast<AccTy>(b[i].y);
  }
  double vector_time = vector_timer.end();

  Timer scalar_timer;
  Vector2D<AccTy> scalar_res = scalar_mac_2d<AccTy>(a, b, N);
  double scalar_time = scalar_timer.end();

  return Result{vector_time, scalar_time,
                (mac_equal(vec_res.x, scalar_res.x) &&
                 mac_equal(vec_res.y, scalar_res.y))};
}

template <typename AccTy, typename InTyA, typename InTyB>
bool init_and_run_mac_2d(double& total_vector_time,
                     double& total_scalar_time,
                     unsigned N) {
  Vector2D<InTyA> *a = new Vector2D<InTyA>[N];
  Vector2D<InTyB> *b = new Vector2D<InTyB>[N];
  for (unsigned i = 0; i < N; ++i) {
    a[i].x = static_cast<InTyA>(fast_rand());
    a[i].y = static_cast<InTyA>(fast_rand());
    b[i].x = static_cast<InTyB>(fast_rand());
    b[i].y = static_cast<InTyB>(fast_rand());
  }
  Result res = mac_2d<AccTy, InTyA, InTyB>(a, b, N);
  total_vector_time += res.vector_msec;
  total_scalar_time += res.scalar_msec;
  delete[] a;
  delete[] b;
  return res.success;
}

template <typename T>
struct Vector3D {
  T x = 0;
  T y = 0;
  T z = 0;
};

template <typename AccTy, typename InTyA, typename InTyB>
SCALAR_REF_ATTR Vector3D<AccTy> scalar_mac_3d(const Vector3D<InTyA>* a,
                                              const Vector3D<InTyB>* b,
                                              unsigned N) {
  Vector3D<AccTy> res;
  #pragma clang loop vectorize(disable)
  for (unsigned i = 0; i < N; ++i) {
    res.x += static_cast<AccTy>(a[i].x) * static_cast<AccTy>(b[i].x);
    res.y += static_cast<AccTy>(a[i].y) * static_cast<AccTy>(b[i].y);
    res.z += static_cast<AccTy>(a[i].z) * static_cast<AccTy>(b[i].z);
  }
  return res;
}

template <typename AccTy, typename InTyA, typename InTyB>
Result mac_3d(Vector3D<InTyA>* a, Vector3D<InTyB>* b, unsigned N) {

  Timer vector_timer;
  Vector3D<AccTy> vec_res;
  for (unsigned i = 0; i < N; ++i) {
    vec_res.x += static_cast<AccTy>(a[i].x) * static_cast<AccTy>(b[i].x);
    vec_res.y += static_cast<AccTy>(a[i].y) * static_cast<AccTy>(b[i].y);
    vec_res.z += static_cast<AccTy>(a[i].z) * static_cast<AccTy>(b[i].z);
  }
  double vector_time = vector_timer.end();

  Timer scalar_timer;
  Vector3D<AccTy> scalar_res = scalar_mac_3d<AccTy>(a, b, N);
  double scalar_time = scalar_timer.end();

  return Result{vector_time, scalar_time,
                (mac_equal(vec_res.x, scalar_res.x) &&
                 mac_equal(vec_res.y, scalar_res.y) &&
                 mac_equal(vec_res.z, scalar_res.z))};
}

template <typename AccTy, typename InTyA, typename InTyB>
bool init_and_run_mac_3d(double& total_vector_time,
                     double& total_scalar_time,
                     unsigned N) {
  Vector3D<InTyA> *a = new Vector3D<InTyA>[N];
  Vector3D<InTyB> *b = new Vector3D<InTyB>[N];
  for (unsigned i = 0; i < N; ++i) {
    a[i].x = static_cast<InTyA>(fast_rand());
    a[i].y = static_cast<InTyA>(fast_rand());
    a[i].z = static_cast<InTyA>(fast_rand());
    b[i].x = static_cast<InTyB>(fast_rand());
    b[i].y = static_cast<InTyB>(fast_rand());
    b[i].z = static_cast<InTyB>(fast_rand());
  }
  Result res = mac_3d<AccTy, InTyA, InTyB>(a, b, N);
  total_vector_time += res.vector_msec;
  total_scalar_time += res.scalar_msec;
  delete[] a;
  delete[] b;
  return res.success;
}

template <typename T>
struct Vector4D {
  T x = 0;
  T y = 0;
  T z = 0;
  T w = 0;
};

template <typename AccTy, typename InTyA, typename InTyB>
SCALAR_REF_ATTR Vector4D<AccTy> scalar_mac_4d(const Vector4D<InTyA>* a,
                                              const Vector4D<InTyB>* b,
                                              unsigned N) {
  Vector4D<AccTy> res;
  #pragma clang loop vectorize(disable)
  for (unsigned i = 0; i < N; ++i) {
    res.x += static_cast<AccTy>(a[i].x) * static_cast<AccTy>(b[i].x);
    res.y += static_cast<AccTy>(a[i].y) * static_cast<AccTy>(b[i].y);
    res.z += static_cast<AccTy>(a[i].z) * static_cast<AccTy>(b[i].z);
    res.w += static_cast<AccTy>(a[i].w) * static_cast<AccTy>(b[i].w);
  }
  return res;
}

template <typename AccTy, typename InTyA, typename InTyB>
Result mac_4d(Vector4D<InTyA>* a, Vector4D<InTyB>* b, unsigned N) {

  Timer vector_timer;
  Vector4D<AccTy> vec_res;
  for (unsigned i = 0; i < N; ++i) {
    vec_res.x += static_cast<AccTy>(a[i].x) * static_cast<AccTy>(b[i].x);
    vec_res.y += static_cast<AccTy>(a[i].y) * static_cast<AccTy>(b[i].y);
    vec_res.z += static_cast<AccTy>(a[i].z) * static_cast<AccTy>(b[i].z);
    vec_res.w += static_cast<AccTy>(a[i].w) * static_cast<AccTy>(b[i].w);
  }
  double vector_time = vector_timer.end();

  Timer scalar_timer;
  Vector4D<AccTy> scalar_res = scalar_mac_4d<AccTy>(a, b, N);
  double scalar_time = scalar_timer.end();

  return Result{vector_time, scalar_time,
                (mac_equal(vec_res.x, scalar_res.x) &&
                 mac_equal(vec_res.y, scalar_res.y) &&
                 mac_equal(vec_res.z, scalar_res.z) &&
                 mac_equal(vec_res.w, scalar_res.w))};
}

template <typename AccTy, typename InTyA, typename InTyB>
bool init_and_run_mac_4d(double& total_vector_time,
                     double& total_scalar_time,
                     unsigned N) {
  Vector4D<InTyA> *a = new Vector4D<InTyA>[N];
  Vector4D<InTyB> *b = new Vector4D<InTyB>[N];
  for (unsigned i = 0; i < N; ++i) {
    a[i].x = static_cast<InTyA>(fast_rand());
    a[i].y = static_cast<InTyA>(fast_rand());
    a[i].z = static_cast<InTyA>(fast_rand());
    a[i].w = static_cast<InTyA>(fast_rand());
    b[i].x = static_cast<InTyB>(fast_rand());
    b[i].y = static_cast<InTyB>(fast_rand());
    b[i].z = static_cast<InTyB>(fast_rand());
    b[i].w = static_cast<InTyB>(fast_rand());
  }
  Result res = mac_4d<AccTy, InTyA, InTyB>(a, b, N);
  total_vector_time += res.vector_msec;
  total_scalar_time += res.scalar_msec;
  delete[] a;
  delete[] b;
  return res.success;
}

#endif // _MAC_H_
