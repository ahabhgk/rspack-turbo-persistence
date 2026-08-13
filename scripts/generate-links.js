"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const GENERATED_LINKS = [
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

function generateLinks({ check = false } = {}) {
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
      throw new Error(
        `refusing to replace ${generatedLink.link}; remove it and run the link generator again`,
      );
    }

    fs.symlinkSync(
      generatedLink.target,
      generatedLink.link,
      generatedLink.type,
    );
  }

  if (missing.length > 0) {
    throw new Error(
      `generated symlinks are missing or stale (${missing.join(", ")}); ` +
        "run `node scripts/cli.js`",
    );
  }
}

module.exports = { generateLinks };
