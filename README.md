# rspack-turbo-persistence

This is a temporary crates.io distribution of Vercel's
[`turbo-persistence`](https://github.com/vercel/next.js/tree/f3edea1b06730ce507aeb1b10c8e4f652ca5540d/turbopack/crates/turbo-persistence)
crate for use by Rspack. The package name intentionally differs from
`turbo-persistence` so it does not reserve the upstream crate name. The Rust
library name remains `turbo_persistence`, so consumers do not need source-code
changes.

The upstream source is tracked as a Git submodule at
`upstream/next.js`. `src` and `LICENSE` are symlinks into that submodule;
`cargo package` flattens those symlinks into the published crate archive. No
forked copy of the source is maintained here.

The currently published source corresponds to
[`vercel/next.js@f3edea1b06730ce507aeb1b10c8e4f652ca5540d`](https://github.com/vercel/next.js/commit/f3edea1b06730ce507aeb1b10c8e4f652ca5540d).

This package will be deprecated when an official upstream package is
available.

## Updating upstream

Initialize the submodule after cloning:

```sh
git submodule update --init
```

To update the source, fetch and check out the desired Next.js revision, then
commit the new gitlink:

```sh
git -C upstream/next.js fetch origin <revision>
git -C upstream/next.js checkout --detach <revision>
git add upstream/next.js
```

Update the package version and upstream links in this README and `Cargo.toml`,
then verify the archive before publishing:

```sh
cargo package --list
cargo publish --dry-run
```

## Upstream documentation

This crate provides a way to persist key-value pairs into a folder and restore
them later. The API allows one write transaction at a time, while multiple
threads can fill that transaction with non-conflicting data concurrently.

See the
[upstream README](https://github.com/vercel/next.js/blob/f3edea1b06730ce507aeb1b10c8e4f652ca5540d/turbopack/crates/turbo-persistence/README.md)
for implementation and on-disk format details.
