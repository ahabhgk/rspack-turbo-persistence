"use strict";

const path = require("node:path");

const INLINED_CRATES = [
  {
    packageName: "auto-hash-map",
    moduleName: "auto_hash_map",
    upstreamDir: path.join("turbopack", "crates", "turbo-tasks-auto-hash-map"),
  },
  {
    packageName: "turbo-bitset",
    moduleName: "turbo_bitset",
    upstreamDir: path.join("turbopack", "crates", "turbo-bitset"),
  },
];

const INLINED_CRATES_BY_NAME = new Map(
  INLINED_CRATES.map((crate) => [crate.packageName, crate]),
);

module.exports = { INLINED_CRATES, INLINED_CRATES_BY_NAME };
