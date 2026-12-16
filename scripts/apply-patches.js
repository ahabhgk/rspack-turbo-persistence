"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { INLINED_CRATES } = require("./inlined-crates");

const ROOT = path.resolve(__dirname, "..");
const UPSTREAM_ROOT = path.join(ROOT, "upstream", "next.js");
const UPSTREAM_SOURCE = path.join(
  UPSTREAM_ROOT,
  "turbopack",
  "crates",
  "turbo-persistence",
  "src",
);
const GENERATED_SOURCE = path.join(ROOT, "src");
const SOURCE_PATCHES = [path.join(ROOT, "patches", "optional-zstd.patch")];

function walkRustFiles(directory, excludedDirs = new Set()) {
  const files = [];

  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!excludedDirs.has(fullPath)) {
        files.push(...walkRustFiles(fullPath, excludedDirs));
      }
    } else if (entry.isFile() && entry.name.endsWith(".rs")) {
      files.push(fullPath);
    }
  }

  return files;
}

const INLINED_CRATE_SHIMS = [
  "// Next.js patches bincode 2.0.1 with a generic-param-aware `impl_borrow_decode!` macro.",
  "// Provide an equivalent internal shim so the inlined crates compile against crates.io bincode 2.0.1.",
  "macro_rules! bincode_impl_borrow_decode {",
  "    ($ty:ty $(, $($params:tt)*)?) => {",
  "        impl<'de, __Context $(, $($params)*)?> ::bincode::BorrowDecode<'de, __Context> for $ty {",
  "            fn borrow_decode<D: ::bincode::de::BorrowDecoder<'de, Context = __Context>>(",
  "                decoder: &mut D,",
  "            ) -> ::core::result::Result<Self, ::bincode::error::DecodeError> {",
  "                ::bincode::Decode::decode(decoder)",
  "            }",
  "        }",
  "    };",
  "}",
  "",
  "#[allow(dead_code)]",
  "mod shrink_to_fit {",
  "    pub(crate) trait ShrinkToFit {",
  "        fn shrink_to_fit(&mut self);",
  "    }",
  "}",
].join("\n");

function inlineWorkspaceCrates(sourceRoot) {
  const excludedDirs = new Set([path.join(sourceRoot, "bin")]);
  const moduleDeclarations = [];

  for (const crate of INLINED_CRATES) {
    const upstreamSource = path.join(UPSTREAM_ROOT, crate.upstreamDir, "src");
    if (!fs.existsSync(upstreamSource)) {
      throw new Error(
        `inlined crate source is missing: ${path.relative(ROOT, upstreamSource)}`,
      );
    }

    const targetDir = path.join(sourceRoot, crate.moduleName);
    if (fs.existsSync(targetDir)) {
      throw new Error(
        `inlined crate module collides with existing path: ${crate.moduleName}`,
      );
    }

    fs.cpSync(upstreamSource, targetDir, { recursive: true });
    const libPath = path.join(targetDir, "lib.rs");
    const modPath = path.join(targetDir, "mod.rs");
    if (!fs.existsSync(libPath)) {
      throw new Error(
        `inlined crate lib.rs is missing: ${path.relative(ROOT, libPath)}`,
      );
    }
    fs.renameSync(libPath, modPath);

    for (const file of walkRustFiles(targetDir)) {
      const content = fs.readFileSync(file, "utf8");
      const rewritten = content
        .replace(/\bcrate::/g, `crate::${crate.moduleName}::`)
        .replace(/\bimpl_borrow_decode!\s*\(/g, "bincode_impl_borrow_decode!(")
        .replace(/(?<![\w:])shrink_to_fit::/g, "crate::shrink_to_fit::");
      if (rewritten !== content) {
        fs.writeFileSync(file, rewritten);
      }
    }

    excludedDirs.add(targetDir);
    moduleDeclarations.push(
      `#[allow(dead_code, unused_imports)]\nmod ${crate.moduleName};`,
    );
  }

  const libRsPath = path.join(sourceRoot, "lib.rs");
  const libRs = fs.readFileSync(libRsPath, "utf8");
  const firstModMatch = /^(?:pub(?:\([^)]*\))?\s+)?mod\s+/m.exec(libRs);
  if (!firstModMatch) {
    throw new Error("failed to locate module declarations in src/lib.rs");
  }
  const injectedLibRs =
    libRs.slice(0, firstModMatch.index) +
    `${INLINED_CRATE_SHIMS}\n\n` +
    `${moduleDeclarations.join("\n")}\n\n` +
    libRs.slice(firstModMatch.index);
  fs.writeFileSync(libRsPath, injectedLibRs);

  const cratePattern = new RegExp(
    `(?<![\\w:])(${INLINED_CRATES.map((crate) => crate.moduleName).join("|")})::`,
    "g",
  );
  for (const file of walkRustFiles(sourceRoot, excludedDirs)) {
    const content = fs.readFileSync(file, "utf8");
    const rewritten = content.replace(cratePattern, "crate::$1::");
    if (rewritten !== content) {
      fs.writeFileSync(file, rewritten);
    }
  }
}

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
    inlineWorkspaceCrates(temporarySource);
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
