#!/usr/bin/env node

"use strict";

const { applyPatches } = require("./apply-patches");
const { generateCargo } = require("./generate-cargo");
const { generateLinks } = require("./generate-links");

function printHelp() {
  process.stdout.write(
    [
      "Usage: cli.js [--check] [--skip-lockfile]",
      "",
      "Generate the links, patched source, and Cargo files for this package.",
      "",
      "Options:",
      "  --check          check that all generated files are up to date",
      "  --skip-lockfile  do not regenerate Cargo.lock",
      "  -h, --help       show this help message",
      "",
    ].join("\n"),
  );
}

function parseArguments(argv) {
  const options = { check: false, help: false, skipLockfile: false };

  for (const argument of argv) {
    if (argument === "--check") {
      options.check = true;
    } else if (argument === "--skip-lockfile") {
      options.skipLockfile = true;
    } else if (argument === "-h" || argument === "--help") {
      options.help = true;
    } else {
      const error = new Error(`unknown argument: ${argument}`);
      error.exitCode = 2;
      throw error;
    }
  }
  return options;
}

function main(argv = process.argv.slice(2)) {
  const options = parseArguments(argv);
  if (options.help) {
    printHelp();
    return;
  }

  generateLinks({ check: options.check });
  applyPatches({ check: options.check });
  generateCargo({
    check: options.check,
    skipLockfile: options.skipLockfile,
  });
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    const message = error.stack || String(error);
    process.stderr.write(message.endsWith("\n") ? message : `${message}\n`);
    process.exitCode = error.exitCode || 1;
  }
}

module.exports = { main };
