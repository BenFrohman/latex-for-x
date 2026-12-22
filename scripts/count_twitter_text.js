#!/usr/bin/env node
// Prints the twitter-text 3.1.0 weighted length and URL spans for each string in a JSON array read from stdin.
// Used by the tests to check the Python character counter against the official library.
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const src = fs.readFileSync(path.join(__dirname, "..", "web", "vendor", "twitter-text-3.1.0.bundle.js"), "utf8");
const ctx = {};
vm.createContext(ctx);
vm.runInContext(src + "\nthis.T = TwitterText;", ctx);
const T = ctx.T;
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { input += d; });
process.stdin.on("end", () => {
  const items = JSON.parse(input);
  const out = items.map((s) => ({
    weighted: T.parseTweet(s).weightedLength,
    urls: T.extractUrlsWithIndices(s).map((u) => [u.indices[0], u.indices[1]]),
  }));
  process.stdout.write(JSON.stringify(out));
});
