"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const UPSTREAM_SOURCE = path.join(
  ROOT,
  "upstream",
  "next.js",
  "turbopack",
  "crates",
  "turbo-persistence",
  "src",
);
const GENERATED_SOURCE = path.join(ROOT, "src");
const SOURCE_PATCHES = [
  path.join(ROOT, "patches", "turbo-persistence-support-32-bit.patch"),
];

function applyPatchFiles(sourceRoot) {
  const directory = path.relative(ROOT, sourceRoot);

  for (const patchFile of SOURCE_PATCHES) {
    const result = spawnSync(
      "git",
      ["apply", `--directory=${directory}`, patchFile],
      {
        cwd: ROOT,
        encoding: "utf8",
      },
    );

    if (result.error) {
      throw result.error;
    }
    if (result.status !== 0) {
      const details = (result.stderr || result.stdout).trim();
      throw new Error(
        `failed to apply ${path.relative(ROOT, patchFile)}` +
          (details ? `:\n${details}` : ""),
      );
    }
  }
}

function patchedSourceIsCurrent(expectedSource) {
  if (!fs.existsSync(GENERATED_SOURCE)) {
    return false;
  }

  const result = spawnSync(
    "git",
    ["diff", "--no-index", "--quiet", expectedSource, GENERATED_SOURCE],
    {
      cwd: ROOT,
      encoding: "utf8",
    },
  );

  if (result.error) {
    throw result.error;
  }
  if (result.status === 0) {
    return true;
  }
  if (result.status === 1) {
    return false;
  }

  const details = (result.stderr || result.stdout).trim();
  throw new Error(
    "failed to compare the patched source" +
      (details ? `:\n${details}` : ""),
  );
}

function applyPatches({ check = false } = {}) {
  if (!fs.existsSync(UPSTREAM_SOURCE)) {
    throw new Error(
      "Next.js submodule is missing; run `git submodule update --init`",
    );
  }

  const temporaryRoot = fs.mkdtempSync(path.join(ROOT, ".patched-source-"));
  const temporarySource = path.join(temporaryRoot, "src");

  try {
    fs.cpSync(UPSTREAM_SOURCE, temporarySource, { recursive: true });
    applyPatchFiles(temporaryRoot);

    if (check) {
      if (!patchedSourceIsCurrent(temporarySource)) {
        throw new Error(
          "patched source is missing or stale; run `node scripts/cli.js`",
        );
      }
      return;
    }

    fs.rmSync(GENERATED_SOURCE, { recursive: true, force: true });
    fs.renameSync(temporarySource, GENERATED_SOURCE);
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

module.exports = { applyPatches };
