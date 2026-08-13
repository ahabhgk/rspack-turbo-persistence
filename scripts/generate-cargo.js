"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const UPSTREAM_ROOT = path.join(ROOT, "upstream", "next.js");
const UPSTREAM_MANIFEST = path.join(
  UPSTREAM_ROOT,
  "turbopack",
  "crates",
  "turbo-persistence",
  "Cargo.toml",
);
const MANIFEST = path.join(ROOT, "Cargo.toml");
const VERSION_FILE = path.join(ROOT, "VERSION");

function run(command, args, cwd = ROOT) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    const details = (result.stderr || result.stdout).trim();
    throw new Error(
      `command failed: ${command} ${args.join(" ")}` +
        (details ? `\n${details}` : ""),
    );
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
    throw new Error(
      `command failed with exit code ${result.status}: ${command} ${args.join(" ")}`,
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
      throw new Error(
        `cannot publish non-registry dependency ${key}: ${dependency.path}`,
      );
    }
    if (!dependency.source.startsWith("registry+")) {
      throw new Error(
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
    throw new Error(
      "Next.js submodule is missing; run `git submodule update --init`",
    );
  }
  return run("git", ["rev-parse", "HEAD"], UPSTREAM_ROOT);
}

function packageVersion() {
  if (!fs.existsSync(VERSION_FILE)) {
    throw new Error("VERSION is missing");
  }

  const version = fs.readFileSync(VERSION_FILE, "utf8").trim();
  if (!version || /\s/.test(version)) {
    throw new Error("VERSION must contain a single version number");
  }
  return version;
}

function generateManifest(revision, version) {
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
    throw new Error(
      "turbo-persistence package is missing from Cargo metadata",
    );
  }

  const lines = [
    "# @generated by scripts/generate-cargo.js; do not edit manually.",
    "",
    "[package]",
    'name = "rspack-turbo-persistence"',
    `version = ${quote(version)}`,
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

function generateCargo({ check = false, skipLockfile = false } = {}) {
  const revision = upstreamRevision();
  const generatedManifest = generateManifest(revision, packageVersion());
  const currentManifest = fs.existsSync(MANIFEST)
    ? fs.readFileSync(MANIFEST, "utf8")
    : "";

  if (check) {
    if (currentManifest !== generatedManifest) {
      throw new Error(
        "Cargo.toml is stale; run `node scripts/cli.js`",
      );
    }
    return;
  }

  if (currentManifest !== generatedManifest) {
    fs.writeFileSync(MANIFEST, generatedManifest);
  }

  if (!skipLockfile) {
    runInherit("cargo", ["generate-lockfile"]);
  }
}

module.exports = { generateCargo };
