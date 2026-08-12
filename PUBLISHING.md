# Publishing

This repository packages the `turbo-persistence` source tracked by the
`upstream/next.js` submodule under the temporary crates.io package name
`rspack-turbo-persistence`.

The source, upstream README, license, Rust toolchain, and rustfmt configuration
are symlinks into the submodule. The files that remain local are publishing
adapters:

- `Cargo.toml`, because the package needs a temporary name and explicit
  versions instead of Next.js `workspace = true` dependencies.
- `Cargo.lock`, because the standalone dependency graph differs from Next.js.
- `VERSION`, this document, and the manifest generator.
- `.gitignore` and `.gitmodules`, which belong to this wrapper repository.

The Next.js `.cargo/config.toml` is intentionally not linked because it
contains workspace-specific environment variables, aliases, linkers, and
Rust flags that are not required by this standalone crate.

Run `python3 scripts/generate-manifest.py` after changing the submodule revision.
The script regenerates `Cargo.toml` and `Cargo.lock` from the upstream package
and workspace manifests.

Before publishing, inspect and verify the generated package:

```sh
cargo package --list
cargo publish --dry-run
```

When an official `turbo-persistence` package becomes available, deprecate this
temporary package and migrate Rspack to the official release.
