// Copyright 2026 Google LLC
//
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file or at
// https://developers.google.com/open-source/licenses/bsd

/**
 * Minimal Web API shims for running webai-compute-benchmark workloads inside V8's d8 shell.
 */

export function normalizePath(inputPath) {
    const isAbs = inputPath.startsWith("/");
    const hasTrailingSlash = inputPath.length > 1 && inputPath.endsWith("/");
    const parts = [];
    for (const part of inputPath.split("/")) {
        if (!part || part === ".") {
            continue;
        }
        if (part === "..") {
            if (parts.length > 0 && parts[parts.length - 1] !== "..") {
                parts.pop();
            } else if (!isAbs) {
                parts.push("..");
            }
        } else {
            parts.push(part);
        }
    }
    let normalized = (isAbs ? "/" : "") + parts.join("/");
    if (!normalized) {
        normalized = isAbs ? "/" : ".";
    }
    if (hasTrailingSlash && !normalized.endsWith("/")) {
        normalized = `${normalized}/`;
    }
    return normalized;
}

export function dirname(filePath) {
    const clean = filePath.endsWith("/") && filePath.length > 1 ? filePath.slice(0, -1) : filePath;
    const idx = clean.lastIndexOf("/");
    if (idx === -1) {
        return ".";
    }
    if (idx === 0) {
        return "/";
    }
    return clean.slice(0, idx);
}

function encodeFilePath(filePath) {
    return filePath.replace(/%/g, "%25").replace(/#/g, "%23").replace(/\?/g, "%3F").replace(/ /g, "%20");
}

export function toFileUrl(filePath, baseDir = undefined) {
    if (filePath.startsWith("file://")) {
        return filePath;
    }
    if (filePath.startsWith("/")) {
        return `file://${encodeFilePath(normalizePath(filePath))}`;
    }
    if (baseDir && baseDir.startsWith("/")) {
        const base = baseDir.endsWith("/") ? baseDir : `${baseDir}/`;
        return `file://${encodeFilePath(normalizePath(`${base}${filePath}`))}`;
    }
    throw new TypeError(`Cannot convert relative path to file URL without an absolute baseDir: ${filePath}`);
}

export function resolveFilePath(urlOrPath, baseDir = ".") {
    let raw = typeof urlOrPath === "string" ? urlOrPath : String(urlOrPath?.url ?? urlOrPath?.href ?? urlOrPath);
    const isFileUrl = /^file:/i.test(raw);
    const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(raw);
    if (schemeMatch && !isFileUrl) {
        throw new TypeError(`Unsupported URL scheme for local file access: ${schemeMatch[1].toLowerCase()}:`);
    }
    const hashIdx = raw.indexOf("#");
    if (hashIdx !== -1) {
        raw = raw.slice(0, hashIdx);
    }
    const queryIdx = raw.indexOf("?");
    if (queryIdx !== -1) {
        raw = raw.slice(0, queryIdx);
    }
    if (isFileUrl) {
        raw = raw.replace(/^file:(?:\/\/)?/i, "");
        if (raw.startsWith("localhost/")) {
            raw = raw.slice("localhost".length);
        }
    }
    try {
        raw = decodeURIComponent(raw);
    } catch {
        // Leave undecodable sequences as-is.
    }
    if (raw.startsWith("/")) {
        return normalizePath(raw);
    }
    const base = baseDir.endsWith("/") ? baseDir : `${baseDir}/`;
    return normalizePath(`${base}${raw}`);
}

function decodeQueryComponent(str) {
    const replaced = str.replace(/\+/g, " ");
    try {
        return decodeURIComponent(replaced);
    } catch {
        // Decode valid %XX byte runs via UTF-8 replacement rather than throwing URIError.
        const decoder = new D8TextDecoder();
        const bytes = [];
        let out = "";
        const flushBytes = () => {
            if (bytes.length > 0) {
                out += decoder.decode(new Uint8Array(bytes));
                bytes.length = 0;
            }
        };
        for (let i = 0; i < replaced.length; i++) {
            if (replaced[i] === "%" && i + 2 < replaced.length && /^[0-9a-fA-F]{2}$/.test(replaced.slice(i + 1, i + 3))) {
                bytes.push(parseInt(replaced.slice(i + 1, i + 3), 16));
                i += 2;
            } else {
                flushBytes();
                out += replaced[i];
            }
        }
        flushBytes();
        return out;
    }
}

export class D8URLSearchParams {
    constructor(init = "") {
        this._entries = [];
        if (init instanceof D8URLSearchParams) {
            for (const [k, v] of init._entries) {
                this._entries.push([k, v]);
            }
        } else if (typeof init === "string") {
            const trimmed = init.startsWith("?") ? init.slice(1) : init;
            if (trimmed) {
                for (const pair of trimmed.split("&")) {
                    if (!pair) {
                        continue;
                    }
                    const eqIdx = pair.indexOf("=");
                    const key = eqIdx === -1 ? pair : pair.slice(0, eqIdx);
                    const value = eqIdx === -1 ? "" : pair.slice(eqIdx + 1);
                    this._entries.push([decodeQueryComponent(key), decodeQueryComponent(value)]);
                }
            }
        } else if (init && typeof init[Symbol.iterator] === "function") {
            for (const [k, v] of init) {
                this._entries.push([String(k), String(v)]);
            }
        } else if (init && typeof init === "object") {
            for (const [k, v] of Object.entries(init)) {
                this._entries.push([String(k), String(v)]);
            }
        }
    }

    append(name, value) {
        this._entries.push([String(name), String(value)]);
    }

    delete(name) {
        const key = String(name);
        this._entries = this._entries.filter(([k]) => k !== key);
    }

    get(name) {
        const key = String(name);
        const found = this._entries.find(([k]) => k === key);
        return found ? found[1] : null;
    }

    getAll(name) {
        const key = String(name);
        return this._entries.filter(([k]) => k === key).map(([, v]) => v);
    }

    has(name) {
        const key = String(name);
        return this._entries.some(([k]) => k === key);
    }

    set(name, value) {
        const key = String(name);
        const val = String(value);
        let replaced = false;
        const next = [];
        for (const entry of this._entries) {
            if (entry[0] === key) {
                if (!replaced) {
                    next.push([key, val]);
                    replaced = true;
                }
            } else {
                next.push(entry);
            }
        }
        if (!replaced) {
            next.push([key, val]);
        }
        this._entries = next;
    }

    *keys() {
        for (const [k] of this._entries) {
            yield k;
        }
    }

    *values() {
        for (const [, v] of this._entries) {
            yield v;
        }
    }

    *entries() {
        for (const entry of this._entries) {
            yield [entry[0], entry[1]];
        }
    }

    forEach(callback, thisArg) {
        for (const [k, v] of this._entries) {
            callback.call(thisArg, v, k, this);
        }
    }

    [Symbol.iterator]() {
        return this.entries();
    }

    toString() {
        return this._entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
    }
}

const SCHEME_REGEX = /^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/s;

function sanitizeUrlInput(value) {
    // Per WHATWG URL spec, remove ASCII tabs/newlines and strip leading/trailing C0 controls and spaces.
    const str = String(value).replace(/[\t\n\r]/g, "");
    let start = 0;
    let end = str.length;
    while (start < end && str.charCodeAt(start) <= 0x20) {
        start++;
    }
    while (end > start && str.charCodeAt(end - 1) <= 0x20) {
        end--;
    }
    return str.slice(start, end);
}

function normalizeUrlPathname(rawPathname) {
    const hadDotEnding = rawPathname === "." || rawPathname === ".." || rawPathname === "/." || rawPathname === "/.." || rawPathname.endsWith("/.") || rawPathname.endsWith("/..");
    let normalized = normalizePath(rawPathname);
    if (hadDotEnding && !normalized.endsWith("/")) {
        normalized = `${normalized}/`;
    }
    return normalized;
}

function parseAbsoluteUrl(raw) {
    const match = SCHEME_REGEX.exec(raw);
    if (!match) {
        return null;
    }
    const protocol = `${match[1].toLowerCase()}:`;
    let rest = match[2];

    let hash = "";
    const hashIdx = rest.indexOf("#");
    if (hashIdx !== -1) {
        hash = rest.slice(hashIdx);
        rest = rest.slice(0, hashIdx);
    }

    let search = "";
    const queryIdx = rest.indexOf("?");
    if (queryIdx !== -1) {
        search = rest.slice(queryIdx);
        rest = rest.slice(0, queryIdx);
    }

    let host = "";
    let pathname = rest;
    if (rest.startsWith("//")) {
        const afterSlashes = rest.slice(2);
        const slashIdx = afterSlashes.indexOf("/");
        if (slashIdx === -1) {
            host = afterSlashes;
            pathname = "/";
        } else {
            host = afterSlashes.slice(0, slashIdx);
            pathname = afterSlashes.slice(slashIdx);
        }
        pathname = normalizeUrlPathname(pathname);
    }

    const origin = protocol === "http:" || protocol === "https:" ? `${protocol}//${host}` : "null";
    const authority = rest.startsWith("//") ? `//${host}` : "";
    const href = `${protocol}${authority}${pathname}${search}${hash}`;
    return { protocol, host, origin, pathname, search, hash, href };
}

export class D8URL {
    constructor(input, base = undefined) {
        const rawInput = sanitizeUrlInput(input);
        if (!rawInput && base === undefined) {
            throw new TypeError("Invalid URL");
        }

        let parsed = rawInput ? parseAbsoluteUrl(rawInput) : null;
        if (!parsed) {
            if (base === undefined) {
                throw new TypeError(`Invalid URL: ${rawInput}`);
            }
            let baseStr = typeof base === "string" ? sanitizeUrlInput(base) : sanitizeUrlInput(base?.href ?? base);
            // d8 sets import.meta.url to a bare filesystem path without a file:// scheme.
            if (baseStr.startsWith("/")) {
                baseStr = toFileUrl(baseStr);
            }
            const parsedBase = parseAbsoluteUrl(baseStr);
            if (!parsedBase) {
                throw new TypeError(`Invalid base URL: ${baseStr}`);
            }

            if (rawInput.startsWith("//")) {
                parsed = parseAbsoluteUrl(`${parsedBase.protocol}${rawInput}`);
                if (!parsed) {
                    throw new TypeError(`Invalid URL: ${rawInput}`);
                }
            } else {
                let rel = rawInput;
                let hash = "";
                const hashIdx = rel.indexOf("#");
                if (hashIdx !== -1) {
                    hash = rel.slice(hashIdx);
                    rel = rel.slice(0, hashIdx);
                }
                let search = "";
                const queryIdx = rel.indexOf("?");
                if (queryIdx !== -1) {
                    search = rel.slice(queryIdx);
                    rel = rel.slice(0, queryIdx);
                }

                let resolvedPathname;
                let resolvedSearch = search;
                if (!rel) {
                    resolvedPathname = parsedBase.pathname;
                    if (!search) {
                        resolvedSearch = parsedBase.search;
                    }
                } else if (rel.startsWith("/")) {
                    resolvedPathname = normalizeUrlPathname(rel);
                } else {
                    const baseDirPath = parsedBase.pathname.endsWith("/") ? parsedBase.pathname : `${dirname(parsedBase.pathname)}/`;
                    resolvedPathname = normalizeUrlPathname(`${baseDirPath}${rel}`);
                }

                const authority = `//${parsedBase.host}`;
                parsed = {
                    protocol: parsedBase.protocol,
                    host: parsedBase.host,
                    origin: parsedBase.origin,
                    pathname: resolvedPathname,
                    search: resolvedSearch,
                    hash,
                    href: `${parsedBase.protocol}${authority}${resolvedPathname}${resolvedSearch}${hash}`,
                };
            }
        }

        this.protocol = parsed.protocol;
        this.host = parsed.host;
        this.origin = parsed.origin;
        this.pathname = parsed.pathname;
        this.search = parsed.search;
        this.hash = parsed.hash;
        this.href = parsed.href;
        this.searchParams = new D8URLSearchParams(parsed.search);
    }

    static parse(input, base = undefined) {
        try {
            return new D8URL(input, base);
        } catch {
            return null;
        }
    }

    toString() {
        return this.href;
    }

    toJSON() {
        return this.href;
    }
}

export class D8TextEncoder {
    constructor() {
        this.encoding = "utf-8";
    }

    encode(str = "") {
        const input = String(str);
        const bytes = [];
        for (let i = 0; i < input.length; i++) {
            let cp = input.codePointAt(i);
            if (cp > 0xffff) {
                i++;
            } else if (cp >= 0xd800 && cp <= 0xdfff) {
                // Replace unpaired UTF-16 surrogates with U+FFFD per WHATWG Encoding Standard.
                cp = 0xfffd;
            }
            if (cp <= 0x7f) {
                bytes.push(cp);
            } else if (cp <= 0x7ff) {
                bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
            } else if (cp <= 0xffff) {
                bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
            } else {
                bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
            }
        }
        return new Uint8Array(bytes);
    }
}

function toUint8Array(input) {
    if (input === undefined || input === null) {
        return new Uint8Array(0);
    }
    if (input instanceof Uint8Array) {
        return input;
    }
    if (ArrayBuffer.isView(input)) {
        return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    if (input instanceof ArrayBuffer || (typeof SharedArrayBuffer !== "undefined" && input instanceof SharedArrayBuffer)) {
        return new Uint8Array(input);
    }
    return new Uint8Array(input);
}

export class D8TextDecoder {
    constructor(label = "utf-8", options = {}) {
        const normalized = String(label).trim().toLowerCase();
        if (normalized === "utf-8" || normalized === "utf8") {
            this.encoding = "utf-8";
        } else if (normalized === "utf-16le" || normalized === "utf16le" || normalized === "utf-16") {
            this.encoding = "utf-16le";
        } else {
            throw new RangeError(`Unsupported TextDecoder encoding: ${label}`);
        }
        this.fatal = Boolean(options?.fatal);
        this.ignoreBOM = Boolean(options?.ignoreBOM);
    }

    _handleInvalid() {
        if (this.fatal) {
            throw new TypeError(`The encoded data was not valid for encoding ${this.encoding}`);
        }
        return "\ufffd";
    }

    decode(input = undefined) {
        const bytes = toUint8Array(input);
        if (this.encoding === "utf-16le") {
            let out = "";
            let i = 0;
            if (!this.ignoreBOM && bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
                i = 2;
            }
            for (; i + 1 < bytes.length; i += 2) {
                const unit = bytes[i] | (bytes[i + 1] << 8);
                if (unit >= 0xd800 && unit <= 0xdbff) {
                    if (i + 3 < bytes.length) {
                        const nextUnit = bytes[i + 2] | (bytes[i + 3] << 8);
                        if (nextUnit >= 0xdc00 && nextUnit <= 0xdfff) {
                            out += String.fromCharCode(unit, nextUnit);
                            i += 2;
                            continue;
                        }
                    }
                    out += this._handleInvalid();
                } else if (unit >= 0xdc00 && unit <= 0xdfff) {
                    out += this._handleInvalid();
                } else {
                    out += String.fromCharCode(unit);
                }
            }
            if (i < bytes.length) {
                out += this._handleInvalid();
            }
            return out;
        }

        let out = "";
        let i = 0;
        if (!this.ignoreBOM && bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
            i = 3;
        }
        while (i < bytes.length) {
            const b0 = bytes[i];
            if (b0 < 0x80) {
                out += String.fromCharCode(b0);
                i++;
            } else if (b0 >= 0xc2 && b0 <= 0xdf) {
                if (i + 1 < bytes.length && (bytes[i + 1] & 0xc0) === 0x80) {
                    out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i + 1] & 0x3f));
                    i += 2;
                } else {
                    out += this._handleInvalid();
                    i++;
                }
            } else if (b0 >= 0xe0 && b0 <= 0xef) {
                const lower = b0 === 0xe0 ? 0xa0 : 0x80;
                const upper = b0 === 0xed ? 0x9f : 0xbf;
                if (i + 1 >= bytes.length || bytes[i + 1] < lower || bytes[i + 1] > upper) {
                    out += this._handleInvalid();
                    i++;
                } else if (i + 2 >= bytes.length || (bytes[i + 2] & 0xc0) !== 0x80) {
                    out += this._handleInvalid();
                    i += 2;
                } else {
                    const cp = ((b0 & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f);
                    out += String.fromCharCode(cp);
                    i += 3;
                }
            } else if (b0 >= 0xf0 && b0 <= 0xf4) {
                const lower = b0 === 0xf0 ? 0x90 : 0x80;
                const upper = b0 === 0xf4 ? 0x8f : 0xbf;
                if (i + 1 >= bytes.length || bytes[i + 1] < lower || bytes[i + 1] > upper) {
                    out += this._handleInvalid();
                    i++;
                } else if (i + 2 >= bytes.length || (bytes[i + 2] & 0xc0) !== 0x80) {
                    out += this._handleInvalid();
                    i += 2;
                } else if (i + 3 >= bytes.length || (bytes[i + 3] & 0xc0) !== 0x80) {
                    out += this._handleInvalid();
                    i += 3;
                } else {
                    const cp = ((b0 & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f);
                    const adj = cp - 0x10000;
                    out += String.fromCharCode(0xd800 | (adj >> 10), 0xdc00 | (adj & 0x3ff));
                    i += 4;
                }
            } else {
                out += this._handleInvalid();
                i++;
            }
        }
        return out;
    }
}

export class D8Headers {
    constructor(init = {}) {
        this._map = new Map();
        if (init instanceof D8Headers) {
            for (const [k, v] of init._map.entries()) {
                this._map.set(k, v);
            }
        } else if (init && typeof init[Symbol.iterator] === "function") {
            for (const [k, v] of init) {
                this._map.set(String(k).toLowerCase(), String(v));
            }
        } else if (init && typeof init === "object") {
            for (const [k, v] of Object.entries(init)) {
                this._map.set(k.toLowerCase(), String(v));
            }
        }
    }

    get(name) {
        const value = this._map.get(String(name).toLowerCase());
        return value === undefined ? null : value;
    }

    has(name) {
        return this._map.has(String(name).toLowerCase());
    }

    set(name, value) {
        this._map.set(String(name).toLowerCase(), String(value));
    }
}

export class D8Response {
    constructor(buffer, { status = 200, statusText = "OK", url = "", headers = {} } = {}) {
        if (buffer === null || buffer === undefined) {
            this._bytes = null;
        } else if (typeof buffer === "string") {
            this._bytes = new D8TextEncoder().encode(buffer);
        } else {
            this._bytes = toUint8Array(buffer);
        }
        this.status = status;
        this.statusText = statusText;
        this.ok = status >= 200 && status < 300;
        this.url = url;
        this.headers = new D8Headers(headers);
        if (this._bytes && !this.headers.has("content-length")) {
            this.headers.set("content-length", String(this._bytes.byteLength));
        }
        const bodyBytes = this._bytes;
        this.body = bodyBytes
            ? {
                  getReader: () => {
                      let readDone = false;
                      return {
                          async read() {
                              if (readDone) {
                                  return { done: true, value: undefined };
                              }
                              readDone = true;
                              return { done: false, value: new Uint8Array(bodyBytes) };
                          },
                      };
                  },
              }
            : null;
    }

    async arrayBuffer() {
        if (!this._bytes) {
            return new ArrayBuffer(0);
        }
        return this._bytes.buffer.slice(this._bytes.byteOffset, this._bytes.byteOffset + this._bytes.byteLength);
    }

    async bytes() {
        return new Uint8Array(await this.arrayBuffer());
    }

    async text() {
        return new D8TextDecoder().decode(this._bytes);
    }

    async json() {
        return JSON.parse(await this.text());
    }
}

function createDeterministicGetRandomValues(seed = 0x12345678) {
    let state = seed >>> 0 || 1;
    return function getRandomValues(typedArray) {
        if (!ArrayBuffer.isView(typedArray)) {
            throw new TypeError("Expected an ArrayBufferView");
        }
        const bytes = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
        for (let i = 0; i < bytes.length; i++) {
            // xorshift32
            state ^= state << 13;
            state ^= state >>> 17;
            state ^= state << 5;
            bytes[i] = state & 0xff;
        }
        return typedArray;
    };
}

/**
 * Installs minimal Web API shims onto `target` (typically `globalThis`) for d8 execution.
 */
export function installD8Shim(target = globalThis, { baseDir = ".", entryUrl = undefined, readBuffer = undefined, fileExists = undefined, executeFile = undefined, force = false } = {}) {
    const readBinary = readBuffer ?? (typeof target.readbuffer === "function" ? (filePath) => target.readbuffer(filePath) : typeof target.d8?.file?.read === "function" ? (filePath) => target.d8.file.read(filePath, "binary") : null);

    const checkExists = fileExists ?? (typeof target.d8?.file?.exists === "function" ? (filePath) => target.d8.file.exists(filePath) : null);
    const runFile = executeFile ?? (typeof target.d8?.file?.execute === "function" ? (filePath) => target.d8.file.execute(filePath) : null);

    if (force || typeof target.URL === "undefined") {
        target.URL = D8URL;
    }
    if (force || typeof target.URLSearchParams === "undefined") {
        target.URLSearchParams = D8URLSearchParams;
    }
    if (force || typeof target.TextEncoder === "undefined") {
        target.TextEncoder = D8TextEncoder;
    }
    if (force || typeof target.TextDecoder === "undefined") {
        target.TextDecoder = D8TextDecoder;
    }
    if (force || typeof target.Headers === "undefined") {
        target.Headers = D8Headers;
    }
    if (force || typeof target.Response === "undefined") {
        target.Response = D8Response;
    }
    if (force || typeof target.crypto === "undefined") {
        target.crypto = { getRandomValues: createDeterministicGetRandomValues() };
    }
    if (force || typeof target.self === "undefined") {
        target.self = target;
    }
    if (force || typeof target.location === "undefined") {
        let href;
        if (entryUrl) {
            href = toFileUrl(entryUrl, baseDir);
        } else if (baseDir.startsWith("/") || baseDir.startsWith("file://")) {
            href = toFileUrl(baseDir.endsWith("/") ? baseDir : `${baseDir}/`);
        } else {
            href = "file:///";
        }
        target.location = { href, search: "" };
    }
    if (force || typeof target.navigator === "undefined") {
        target.navigator = {
            hardwareConcurrency: 1,
            language: "en-US",
            userAgent: "d8",
        };
    }

    if (target.performance) {
        if (typeof target.performance.timeOrigin !== "number") {
            const nowOffset = typeof target.performance.now === "function" ? target.performance.now() : 0;
            target.performance.timeOrigin = Date.now() - nowOffset;
        }
        if (typeof target.performance.mark !== "function") {
            target.performance.mark = (name) => ({ entryType: "mark", name, startTime: target.performance.now(), duration: 0 });
        }
        if (typeof target.performance.measure !== "function") {
            target.performance.measure = () => {};
        }
    }

    if (force || typeof target.fetch === "undefined") {
        target.fetch = async function d8Fetch(input) {
            if (!readBinary) {
                throw new Error("d8 file reader (readbuffer / d8.file.read) is not available.");
            }
            const filePath = resolveFilePath(input, baseDir);
            if (checkExists && !checkExists(filePath)) {
                return new D8Response(null, { status: 404, statusText: "Not Found", url: filePath });
            }
            let buffer;
            try {
                buffer = readBinary(filePath);
            } catch (error) {
                if (!checkExists) {
                    return new D8Response(null, { status: 404, statusText: error?.message ?? "Not Found", url: filePath });
                }
                throw error;
            }
            if (buffer === undefined || buffer === null) {
                return new D8Response(null, { status: 404, statusText: "Not Found", url: filePath });
            }
            return new D8Response(buffer, { status: 200, statusText: "OK", url: filePath });
        };
    }

    if (target.WebAssembly) {
        if (force || typeof target.WebAssembly.compileStreaming !== "function") {
            target.WebAssembly.compileStreaming = async function compileStreaming(source) {
                const response = await source;
                if (!response.ok) {
                    throw new Error(`Failed to fetch Wasm module ${response.url}: ${response.status} ${response.statusText}`);
                }
                return target.WebAssembly.compile(await response.arrayBuffer());
            };
        }
        if (force || typeof target.WebAssembly.instantiateStreaming !== "function") {
            target.WebAssembly.instantiateStreaming = async function instantiateStreaming(source, importObject) {
                const response = await source;
                if (!response.ok) {
                    throw new Error(`Failed to fetch Wasm module ${response.url}: ${response.status} ${response.statusText}`);
                }
                return target.WebAssembly.instantiate(await response.arrayBuffer(), importObject);
            };
        }
    }

    if (runFile && (force || typeof target.importScripts === "undefined")) {
        target.importScripts = function importScripts(...urls) {
            for (const url of urls) {
                runFile(resolveFilePath(url, baseDir));
            }
        };
    }
}
