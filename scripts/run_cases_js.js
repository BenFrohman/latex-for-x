#!/usr/bin/env node
// Runs shared/cases.json through the browser converter (shared/converter.js) and prints JSON results.
"use strict";
const fs = require("fs");
const path = require("path");
const root = path.dirname(__dirname);
const L = require(path.join(root, "shared", "converter.js"));
const tables = JSON.parse(fs.readFileSync(path.join(root, "shared", "symbols.json"), "utf8"));
const file = process.argv[2] || path.join(root, "shared", "cases.json");
const cases = JSON.parse(fs.readFileSync(file, "utf8")).cases;
const conv = L.create(tables);
const out = cases.map((c) => {
  const r = conv.convert(c.input);
  return { id: c.id, text: r.text, linearized: r.linearized.length, flagged: r.flagged.length, malformed: r.malformed.length };
});
process.stdout.write(JSON.stringify(out));
