"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { INLINED_CRATES_BY_NAME } = require("./inlined-crates");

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

const EXTRA_FEATURES = {
  zstd: ["dep:zstd"],
};

const DEPENDENCY_OVERRIDES = new Map([
  ["bincode", { uses_default_features: false, features: ["std"] }],
  ["dashmap", { req: ">=6.1, <8" }],
  ["shrink-to-fit", null],
  ["zstd", { optional: true }],
]);

const OMITTED_BENCHMARK_DEV_DEPENDENCIES = new Set([
  "criterion",
  "turbo-tasks-malloc",
]);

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

function mergeDependency(existing, incoming) {
  if (
    existing.name !== incoming.name ||
    existing.req !== incoming.req ||
    existing.registry !== incoming.registry
  ) {
    throw new Error(
      `conflicting dependency specs for ${dependencyKey(existing)}: ` +
        `${existing.name}@${existing.req} vs ${incoming.name}@${incoming.req}`,
    );
  }

  const features = [...new Set([...existing.features, ...incoming.features])];
  return {
    ...existing,
    features,
    uses_default_features:
      existing.uses_default_features || incoming.uses_default_features,
    optional: existing.optional && incoming.optional,
  };
}

function addDependency(groups, target, kind, dependency) {
  const key = dependencyKey(dependency);
  const groupKey = JSON.stringify([target, kind]);
  if (!groups.has(groupKey)) {
    groups.set(groupKey, { target, kind, dependencies: new Map() });
  }

  const normalized = {
    ...dependency,
    features: [...new Set(dependency.features)],
  };
  const group = groups.get(groupKey);
  if (group.dependencies.has(key)) {
    group.dependencies.set(
      key,
      mergeDependency(group.dependencies.get(key), normalized),
    );
  } else {
    group.dependencies.set(key, normalized);
  }
}

function collectPackageDependencies(
  pkg,
  packagesByName,
  groups,
  { includeDev, inheritedTarget = null, visited = new Set(), matchedOverrides },
) {
  if (visited.has(pkg.name)) {
    return;
  }
  visited.add(pkg.name);

  for (const dependency of pkg.dependencies) {
    const kind = dependency.kind || "normal";
    const key = dependencyKey(dependency);

    if (kind === "dev" && !includeDev) {
      continue;
    }

    if (kind === "dev" && OMITTED_BENCHMARK_DEV_DEPENDENCIES.has(key)) {
      continue;
    }

    if (dependency.target && inheritedTarget && dependency.target !== inheritedTarget) {
      throw new Error(
        `cannot combine target-specific dependency ${key} (${dependency.target}) ` +
          `under ${inheritedTarget}`,
      );
    }
    const target = dependency.target || inheritedTarget;

    if (
      kind === "normal" &&
      dependency.source === null &&
      INLINED_CRATES_BY_NAME.has(dependency.name)
    ) {
      const inlinedCrate = INLINED_CRATES_BY_NAME.get(dependency.name);
      const inlinedPkg = packagesByName.get(dependency.name);
      if (!inlinedPkg) {
        throw new Error(
          `inlined workspace crate ${dependency.name} is missing from Cargo metadata`,
        );
      }
      const expectedPath = path.join(UPSTREAM_ROOT, inlinedCrate.upstreamDir);
      if (dependency.path && path.resolve(dependency.path) !== path.resolve(expectedPath)) {
        throw new Error(
          `unexpected path for inlined crate ${dependency.name}: ${dependency.path}`,
        );
      }
      collectPackageDependencies(inlinedPkg, packagesByName, groups, {
        includeDev: false,
        inheritedTarget: target,
        visited,
        matchedOverrides,
      });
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

    if (kind === "normal" && DEPENDENCY_OVERRIDES.has(key)) {
      matchedOverrides.add(key);
      const override = DEPENDENCY_OVERRIDES.get(key);
      if (override === null) {
        continue;
      }
      addDependency(groups, target, kind, { ...dependency, ...override });
      continue;
    }

    addDependency(groups, target, kind, dependency);
  }
}

function dependencyGroups(pkg, packagesByName) {
  const groups = new Map();
  const matchedOverrides = new Set();
  collectPackageDependencies(pkg, packagesByName, groups, {
    includeDev: true,
    matchedOverrides,
  });

  for (const key of DEPENDENCY_OVERRIDES.keys()) {
    if (!matchedOverrides.has(key)) {
      throw new Error(`unused dependency override: ${key}`);
    }
  }

  return [...groups.values()].map((group) => ({
    target: group.target,
    kind: group.kind,
    dependencies: [...group.dependencies.values()].sort((left, right) =>
      compareStrings(dependencyKey(left), dependencyKey(right)),
    ),
  }));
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
  const packagesByName = new Map(
    metadata.packages.map((candidate) => [candidate.name, candidate]),
  );
  const pkg = packagesByName.get("turbo-persistence");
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

  const features = { ...pkg.features };
  for (const [name, value] of Object.entries(EXTRA_FEATURES)) {
    if (Object.prototype.hasOwnProperty.call(features, name)) {
      throw new Error(
        `upstream now defines feature ${name}; update EXTRA_FEATURES`,
      );
    }
    features[name] = value;
  }
  const featureNames = Object.keys(features).sort(compareStrings);
  if (featureNames.length > 0) {
    lines.push("", "[features]");
    for (const name of featureNames) {
      lines.push(`${name} = [${features[name].map(quote).join(", ")}]`);
    }
  }

  const kindOrder = { normal: 0, build: 1, dev: 2 };
  const groups = dependencyGroups(pkg, packagesByName).sort((left, right) => {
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
    const requiredFeatures = binary["required-features"] || [];
    if (requiredFeatures.length > 0) {
      lines.push(
        `required-features = [${requiredFeatures.map(quote).join(", ")}]`,
      );
    }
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
