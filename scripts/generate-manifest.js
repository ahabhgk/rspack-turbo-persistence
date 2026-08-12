#!/usr/bin/env node

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const UPSTREAM_ROOT = path.join(ROOT, "upstream", "next.js");
const UPSTREAM_CRATE = path.join(
  UPSTREAM_ROOT,
  "turbopack",
  "crates",
  "turbo-persistence",
);
const UPSTREAM_MANIFEST = path.join(UPSTREAM_CRATE, "Cargo.toml");
const MANIFEST = path.join(ROOT, "Cargo.toml");
const PACKAGE_VERSION = "0.1.0";
const GENERATED_LINKS = [
  {
    link: path.join(ROOT, "src"),
    target: "upstream/next.js/turbopack/crates/turbo-persistence/src",
    type: "dir",
  },
  {
    link: path.join(ROOT, "LICENSE"),
    target: "upstream/next.js/license.md",
    type: "file",
  },
  {
    link: path.join(ROOT, "rust-toolchain.toml"),
    target: "upstream/next.js/rust-toolchain.toml",
    type: "file",
  },
  {
    link: path.join(ROOT, ".rustfmt.toml"),
    target: "upstream/next.js/.rustfmt.toml",
    type: "file",
  },
];

function exitWithError(message, code = 1) {
  process.stderr.write(message.endsWith("\n") ? message : `${message}\n`);
  process.exit(code);
}

function run(command, args, cwd = ROOT) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.stderr.write(result.stderr);
    process.exit(result.status ?? 1);
  }
  return result.stdout.trim();
}

function runInherit(command, args, cwd = ROOT) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function lstat(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (error) {
    if (error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

function ensureGeneratedLinks(check) {
  const missing = [];

  for (const generatedLink of GENERATED_LINKS) {
    const stats = lstat(generatedLink.link);
    if (
      stats?.isSymbolicLink() &&
      fs.readlinkSync(generatedLink.link) === generatedLink.target
    ) {
      continue;
    }

    if (check) {
      missing.push(path.basename(generatedLink.link));
      continue;
    }

    if (stats) {
      exitWithError(
        `refusing to replace ${generatedLink.link}; remove it and run the generator again`,
      );
    }

    fs.symlinkSync(
      generatedLink.target,
      generatedLink.link,
      generatedLink.type,
    );
  }

  if (missing.length > 0) {
    exitWithError(
      `generated symlinks are missing or stale (${missing.join(", ")}); ` +
        "run `node scripts/generate-manifest.js`",
    );
  }
}

function quote(value) {
  return JSON.stringify(value);
}

function versionRequirement(requirement) {
  return requirement.startsWith("^") ? requirement.slice(1) : requirement;
}

function dependencyKey(dependency) {
  return dependency.rename || dependency.name;
}

function renderDependency(dependency) {
  const requirement = versionRequirement(dependency.req);
  const fields = [];

  if (dependency.rename) {
    fields.push(["package", dependency.name]);
  }
  fields.push(["version", requirement]);
  if (!dependency.uses_default_features) {
    fields.push(["default-features", false]);
  }
  if (dependency.features.length > 0) {
    fields.push(["features", dependency.features]);
  }
  if (dependency.optional) {
    fields.push(["optional", true]);
  }
  if (dependency.registry) {
    fields.push(["registry", dependency.registry]);
  }

  if (fields.length === 1 && fields[0][0] === "version") {
    return quote(requirement);
  }

  const rendered = fields.map(([key, value]) => {
    if (typeof value === "boolean") {
      return `${key} = ${value}`;
    }
    if (Array.isArray(value)) {
      return `${key} = [${value.map(quote).join(", ")}]`;
    }
    return `${key} = ${quote(value)}`;
  });
  return `{ ${rendered.join(", ")} }`;
}

function compareStrings(left, right) {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function dependencyGroups(pkg) {
  const groups = new Map();

  for (const dependency of pkg.dependencies) {
    const kind = dependency.kind || "normal";
    const key = dependencyKey(dependency);

    // The upstream benchmark is intentionally not part of this package.
    if (kind === "dev" && key === "criterion") {
      continue;
    }

    // crates.io cannot resolve unpublished Next.js workspace path dependencies.
    // turbo-tasks-malloc is only used by the omitted benchmark harness.
    if (kind === "dev" && dependency.source === null) {
      continue;
    }

    if (dependency.source === null) {
      exitWithError(
        `cannot publish non-registry dependency ${key}: ${dependency.path}`,
      );
    }
    if (!dependency.source.startsWith("registry+")) {
      exitWithError(
        `cannot publish non-registry dependency ${key}: ${dependency.source}`,
      );
    }

    const target = dependency.target;
    const groupKey = JSON.stringify([target, kind]);
    if (!groups.has(groupKey)) {
      groups.set(groupKey, { target, kind, dependencies: [] });
    }
    groups.get(groupKey).dependencies.push(dependency);
  }

  for (const group of groups.values()) {
    group.dependencies.sort((left, right) =>
      compareStrings(dependencyKey(left), dependencyKey(right)),
    );
  }
  return [...groups.values()];
}

function renderDependencyGroup(target, kind, dependencies) {
  const sections = {
    normal: "dependencies",
    dev: "dev-dependencies",
    build: "build-dependencies",
  };
  const section = sections[kind];
  const header = target
    ? `[target.${quote(target)}.${section}]`
    : `[${section}]`;
  const lines = [header];
  const width = Math.max(
    ...dependencies.map((dependency) => dependencyKey(dependency).length),
  );

  for (const dependency of dependencies) {
    const key = dependencyKey(dependency);
    lines.push(`${key.padEnd(width)} = ${renderDependency(dependency)}`);
  }
  return lines;
}

function upstreamRevision() {
  if (!fs.existsSync(UPSTREAM_MANIFEST)) {
    exitWithError(
      "Next.js submodule is missing; run `git submodule update --init`",
    );
  }
  return run("git", ["rev-parse", "HEAD"], UPSTREAM_ROOT);
}

function generateManifest(revision) {
  const metadata = JSON.parse(
    run("cargo", [
      "metadata",
      "--format-version",
      "1",
      "--no-deps",
      "--manifest-path",
      UPSTREAM_MANIFEST,
    ]),
  );
  const pkg = metadata.packages.find(
    (candidate) => candidate.name === "turbo-persistence",
  );
  if (!pkg) {
    exitWithError("turbo-persistence package is missing from Cargo metadata");
  }

  const lines = [
    "# @generated by scripts/generate-manifest.js; do not edit manually.",
    "",
    "[package]",
    'name = "rspack-turbo-persistence"',
    `version = ${quote(PACKAGE_VERSION)}`,
    `edition = ${quote(pkg.edition)}`,
    `license = ${quote(pkg.license)}`,
    'description = "Temporary crates.io distribution of Vercel\'s turbo-persistence crate for Rspack"',
    'readme = "README.md"',
    'repository = "https://github.com/vercel/next.js"',
    `homepage = "https://github.com/vercel/next.js/tree/${revision}/turbopack/crates/turbo-persistence"`,
    'keywords = ["cache", "database", "persistence", "rspack"]',
    'categories = ["caching", "database-implementations"]',
    'include = ["src/**/*", "Cargo.toml", "README.md", "LICENSE"]',
    "",
    "[package.metadata.rspack-turbo-persistence]",
    `upstream-revision = ${quote(revision)}`,
    `upstream-version = ${quote(pkg.version)}`,
    "",
    "[lib]",
    'name = "turbo_persistence"',
  ];

  const featureNames = Object.keys(pkg.features).sort(compareStrings);
  if (featureNames.length > 0) {
    lines.push("", "[features]");
    for (const name of featureNames) {
      lines.push(`${name} = [${pkg.features[name].map(quote).join(", ")}]`);
    }
  }

  const kindOrder = { normal: 0, build: 1, dev: 2 };
  const groups = dependencyGroups(pkg).sort((left, right) => {
    const targetOrder = compareStrings(left.target || "", right.target || "");
    return targetOrder || kindOrder[left.kind] - kindOrder[right.kind];
  });
  for (const group of groups) {
    lines.push(
      "",
      ...renderDependencyGroup(
        group.target,
        group.kind,
        group.dependencies,
      ),
    );
  }

  const crateRoot = path.dirname(pkg.manifest_path);
  const binaries = pkg.targets
    .filter((target) => target.kind.includes("bin"))
    .sort((left, right) => compareStrings(left.name, right.name));
  for (const binary of binaries) {
    const relativePath = path.relative(crateRoot, binary.src_path);
    const manifestPath = relativePath.split(path.sep).join("/");
    lines.push(
      "",
      "[[bin]]",
      `name = ${quote(binary.name)}`,
      `path = ${quote(manifestPath)}`,
    );
  }

  return `${lines.join("\n")}\n`;
}

function printHelp() {
  process.stdout.write(
    [
      "Usage: generate-manifest.js [--check] [--skip-lockfile]",
      "",
      "Options:",
      "  --check          check that Cargo.toml is up to date",
      "  --skip-lockfile  do not regenerate Cargo.lock",
      "  -h, --help       show this help message",
      "",
    ].join("\n"),
  );
}

function parseArguments(argv) {
  const args = { check: false, skipLockfile: false };

  for (const argument of argv) {
    if (argument === "--check") {
      args.check = true;
    } else if (argument === "--skip-lockfile") {
      args.skipLockfile = true;
    } else if (argument === "-h" || argument === "--help") {
      printHelp();
      process.exit(0);
    } else {
      exitWithError(`unknown argument: ${argument}`, 2);
    }
  }
  return args;
}

function main() {
  const args = parseArguments(process.argv.slice(2));
  ensureGeneratedLinks(args.check);
  const revision = upstreamRevision();
  const generatedManifest = generateManifest(revision);
  const currentManifest = fs.existsSync(MANIFEST)
    ? fs.readFileSync(MANIFEST, "utf8")
    : "";

  if (args.check) {
    if (currentManifest !== generatedManifest) {
      exitWithError(
        "Cargo.toml is stale; run `node scripts/generate-manifest.js`",
      );
    }
    return;
  }

  if (currentManifest !== generatedManifest) {
    fs.writeFileSync(MANIFEST, generatedManifest);
  }

  if (!args.skipLockfile) {
    runInherit("cargo", ["generate-lockfile"]);
  }
}

try {
  main();
} catch (error) {
  exitWithError(error.stack || String(error));
}
