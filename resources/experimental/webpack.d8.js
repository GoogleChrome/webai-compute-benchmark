// Copyright 2026 Google LLC
//
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file or at
// https://developers.google.com/open-source/licenses/bsd

const path = require("path");

module.exports = {
    mode: "production",
    devtool: "source-map",
    cache: {
        type: "filesystem",
        name: "experimental-d8",
    },
    target: ["web", "es2020"],
    experiments: {
        outputModule: true,
    },
    entry: {
        "eigen-eig33": "./src/eigen/eig33.mjs",
        "eigen-geometry": "./src/eigen/geometry.mjs",
        ggml: "./src/ggml/benchmark.mjs",
        meshoptimizer: "./src/meshoptimizer/benchmark.mjs",
        "microkernels-mac": "./src/microkernels/mac.mjs",
        "microkernels-convert": "./src/microkernels/convert.mjs",
        "ncnn-resnet50-int8": "./src/ncnn/resnet50-int8.mjs",
        "ncnn-efficientnetv2-b0": "./src/ncnn/efficientnetv2-b0.mjs",
        "ncnn-yolov4-tiny": "./src/ncnn/yolov4-tiny.mjs",
        "tract-onnx-mobilenet-v2": "./src/tract/onnx-mobilenet-v2.mjs",
        "tract-pytorch-resnet": "./src/tract/pytorch-resnet.mjs",
        "tract-tflite-mobilenet-v3": "./src/tract/tflite-mobilenet-v3.mjs",
    },
    output: {
        filename: "[name].mjs",
        path: path.resolve(__dirname, "dist-d8"),
        publicPath: "",
        module: true,
        library: {
            type: "module",
        },
        clean: true,
    },
    module: {
        rules: [
            {
                test: /\.(png|svg|jpg|jpeg|gif|wav)$/i,
                type: "asset/resource",
            },
        ],
    },
    optimization: {
        splitChunks: false,
        runtimeChunk: false,
    },
    performance: {
        hints: false,
    },
};
