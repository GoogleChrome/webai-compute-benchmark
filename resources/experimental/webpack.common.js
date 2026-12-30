const fs = require("fs");
const path = require("path");
const HtmlWebpackPlugin = require("html-webpack-plugin");

module.exports = {
    cache: {
        type: "filesystem",
    },
    target: ["web", "es2020"],
    entry: {
        gemma: "./src/gemma/benchmark.mjs",
        "litert-lm": "./src/litert-lm/benchmark.mjs",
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
        "xnnpack-gemm": "./src/xnnpack/gemm.mjs",
        "xnnpack-transformer": "./src/xnnpack/transformer.mjs",
        "xnnpack-mobilenet": "./src/xnnpack/mobilenet.mjs",
        "llama-cpp-wasm": "./src/llama-cpp/wasm.mjs",
        "llama-cpp-webgpu": "./src/llama-cpp/webgpu.mjs",
    },
    plugins: [
        new HtmlWebpackPlugin({
            title: "Experimental Gemma Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "gemma.html",
            chunks: ["gemma"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental LiteRT-LM Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "litert-lm.html",
            chunks: ["litert-lm"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental GGML Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "ggml.html",
            chunks: ["ggml"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental Meshoptimizer Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "meshoptimizer.html",
            chunks: ["meshoptimizer"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental Microkernels MAC Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "microkernels-mac.html",
            chunks: ["microkernels-mac"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental Microkernels Convert Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "microkernels-convert.html",
            chunks: ["microkernels-convert"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental NCNN ResNet50-INT8 Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "ncnn-resnet50-int8.html",
            chunks: ["ncnn-resnet50-int8"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental NCNN EfficientNetV2-B0 Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "ncnn-efficientnetv2-b0.html",
            chunks: ["ncnn-efficientnetv2-b0"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental NCNN YOLOv4-Tiny Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "ncnn-yolov4-tiny.html",
            chunks: ["ncnn-yolov4-tiny"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental Tract ONNX MobileNetV2 Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "tract-onnx-mobilenet-v2.html",
            chunks: ["tract-onnx-mobilenet-v2"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental Tract PyTorch ResNet Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "tract-pytorch-resnet.html",
            chunks: ["tract-pytorch-resnet"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental Tract TFLite MobileNetV3 Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "tract-tflite-mobilenet-v3.html",
            chunks: ["tract-tflite-mobilenet-v3"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental Llama.cpp Wasm Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "llama-cpp-wasm.html",
            chunks: ["llama-cpp-wasm"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental Llama.cpp WebGPU Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "llama-cpp-webgpu.html",
            chunks: ["llama-cpp-webgpu"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental Eigen Eig33 Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "eigen-eig33.html",
            chunks: ["eigen-eig33"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental Eigen Geometry Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "eigen-geometry.html",
            chunks: ["eigen-geometry"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental XNNPACK GEMM Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "xnnpack-gemm.html",
            chunks: ["xnnpack-gemm"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental XNNPACK Transformer Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "xnnpack-transformer.html",
            chunks: ["xnnpack-transformer"],
        }),
        new HtmlWebpackPlugin({
            title: "Experimental XNNPACK MobileNet Runner",
            template: path.resolve(__dirname, "src", "console-runner.html"),
            filename: "xnnpack-mobilenet.html",
            chunks: ["xnnpack-mobilenet"],
        }),
        {
            apply(compiler) {
                compiler.hooks.afterEmit.tap("CopyWasmPlugin", () => {
                    fs.cpSync(path.resolve(__dirname, "node_modules/@litert-lm/core/wasm"), path.resolve(__dirname, "dist/resources/wasm"), { recursive: true, force: true });
                    fs.cpSync(path.resolve(__dirname, "node_modules/@wllama/wllama/esm/wasm/wllama.wasm"), path.resolve(__dirname, "dist/resources/wasm/wllama.wasm"), { force: true });
                });
            },
        },
    ],
    output: {
        filename: "[name].bundle.js",
        path: path.resolve(__dirname, "dist"),
        clean: true,
    },
    module: {
        rules: [
            {
                test: /\.(png|svg|jpg|jpeg|gif|wav)$/i,
                type: "asset/resource",
                //type: "asset/inline",
            },
        ],
    },
    optimization: {
        // Separate out the common code.
        splitChunks: {
            chunks: "all",
        },
    },
};
