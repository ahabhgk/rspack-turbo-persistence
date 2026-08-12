#!/usr/bin/env python3

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple


ROOT = Path(__file__).resolve().parent.parent
UPSTREAM_ROOT = ROOT / "upstream" / "next.js"
UPSTREAM_CRATE = UPSTREAM_ROOT / "turbopack" / "crates" / "turbo-persistence"
UPSTREAM_MANIFEST = UPSTREAM_CRATE / "Cargo.toml"
MANIFEST = ROOT / "Cargo.toml"
PACKAGE_VERSION = "0.1.0"
GENERATED_LINKS = {
    ROOT / "src": Path("upstream/next.js/turbopack/crates/turbo-persistence/src"),
    ROOT / "LICENSE": Path("upstream/next.js/license.md"),
    ROOT / "rust-toolchain.toml": Path("upstream/next.js/rust-toolchain.toml"),
    ROOT / ".rustfmt.toml": Path("upstream/next.js/.rustfmt.toml"),
}


def run(*args: str, cwd: Path = ROOT) -> str:
    result = subprocess.run(
        args,
        cwd=cwd,
        check=False,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    if result.returncode != 0:
        sys.stderr.write(result.stderr)
        raise SystemExit(result.returncode)
    return result.stdout.strip()


def ensure_generated_links(check: bool) -> None:
    missing = []
    for link, target in GENERATED_LINKS.items():
        if link.is_symlink() and link.readlink() == target:
            continue
        if check:
            missing.append(link.name)
            continue
        if link.exists() or link.is_symlink():
            raise SystemExit(
                f"refusing to replace {link}; remove it and run the generator again"
            )
        link.symlink_to(target, target_is_directory=target.name == "src")

    if missing:
        names = ", ".join(missing)
        raise SystemExit(
            f"generated symlinks are missing or stale ({names}); "
            "run `python3 scripts/generate-manifest.py`"
        )


def quote(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def version_requirement(requirement: str) -> str:
    if requirement.startswith("^"):
        return requirement[1:]
    return requirement


def dependency_key(dependency: dict) -> str:
    return dependency.get("rename") or dependency["name"]


def render_dependency(dependency: dict) -> str:
    requirement = version_requirement(dependency["req"])
    fields: List[Tuple[str, object]] = []

    if dependency.get("rename"):
        fields.append(("package", dependency["name"]))
    fields.append(("version", requirement))
    if not dependency["uses_default_features"]:
        fields.append(("default-features", False))
    if dependency["features"]:
        fields.append(("features", dependency["features"]))
    if dependency["optional"]:
        fields.append(("optional", True))
    if dependency.get("registry"):
        fields.append(("registry", dependency["registry"]))

    if len(fields) == 1 and fields[0][0] == "version":
        return quote(requirement)

    rendered = []
    for key, value in fields:
        if isinstance(value, bool):
            rendered.append(f"{key} = {str(value).lower()}")
        elif isinstance(value, list):
            items = ", ".join(quote(item) for item in value)
            rendered.append(f"{key} = [{items}]")
        else:
            rendered.append(f"{key} = {quote(value)}")
    return "{ " + ", ".join(rendered) + " }"


def dependency_groups(package: dict) -> Dict[Tuple[Optional[str], str], List[dict]]:
    groups: Dict[Tuple[Optional[str], str], List[dict]] = {}
    for dependency in package["dependencies"]:
        kind = dependency["kind"] or "normal"
        key = dependency_key(dependency)

        # The upstream benchmark is intentionally not part of this package.
        if kind == "dev" and key == "criterion":
            continue

        # crates.io cannot resolve unpublished Next.js workspace path dependencies.
        # turbo-tasks-malloc is only used by the omitted benchmark harness.
        if kind == "dev" and dependency["source"] is None:
            continue

        if dependency["source"] is None:
            raise SystemExit(
                f"cannot publish non-registry dependency {key}: {dependency.get('path')}"
            )
        if not dependency["source"].startswith("registry+"):
            raise SystemExit(
                f"cannot publish non-registry dependency {key}: {dependency['source']}"
            )

        target = dependency.get("target")
        groups.setdefault((target, kind), []).append(dependency)

    for dependencies in groups.values():
        dependencies.sort(key=dependency_key)
    return groups


def render_dependency_group(
    target: Optional[str], kind: str, dependencies: List[dict]
) -> List[str]:
    section = {
        "normal": "dependencies",
        "dev": "dev-dependencies",
        "build": "build-dependencies",
    }[kind]
    if target:
        header = f"[target.{quote(target)}.{section}]"
    else:
        header = f"[{section}]"

    lines = [header]
    width = max(len(dependency_key(dependency)) for dependency in dependencies)
    for dependency in dependencies:
        key = dependency_key(dependency)
        lines.append(f"{key.ljust(width)} = {render_dependency(dependency)}")
    return lines


def upstream_revision() -> str:
    if not UPSTREAM_MANIFEST.is_file():
        raise SystemExit("Next.js submodule is missing; run `git submodule update --init`")
    return run("git", "rev-parse", "HEAD", cwd=UPSTREAM_ROOT)


def generate_manifest(revision: str) -> str:

    metadata = json.loads(
        run(
            "cargo",
            "metadata",
            "--format-version",
            "1",
            "--no-deps",
            "--manifest-path",
            str(UPSTREAM_MANIFEST),
        )
    )
    package = next(
        package
        for package in metadata["packages"]
        if package["name"] == "turbo-persistence"
    )
    version = PACKAGE_VERSION

    lines = [
        "# @generated by scripts/generate-manifest.py; do not edit manually.",
        "",
        "[package]",
        'name = "rspack-turbo-persistence"',
        f"version = {quote(version)}",
        f"edition = {quote(package['edition'])}",
        f"license = {quote(package['license'])}",
        'description = "Temporary crates.io distribution of Vercel\'s turbo-persistence crate for Rspack"',
        'readme = "README.md"',
        'repository = "https://github.com/vercel/next.js"',
        f'homepage = "https://github.com/vercel/next.js/tree/{revision}/turbopack/crates/turbo-persistence"',
        'keywords = ["cache", "database", "persistence", "rspack"]',
        'categories = ["caching", "database-implementations"]',
        'include = ["src/**/*", "Cargo.toml", "README.md", "LICENSE"]',
        "",
        "[package.metadata.rspack-turbo-persistence]",
        f"upstream-revision = {quote(revision)}",
        f"upstream-version = {quote(package['version'])}",
        "",
        "[lib]",
        'name = "turbo_persistence"',
    ]

    features = package["features"]
    if features:
        lines.extend(["", "[features]"])
        for name in sorted(features):
            values = ", ".join(quote(value) for value in features[name])
            lines.append(f"{name} = [{values}]")

    groups = dependency_groups(package)
    kind_order = {"normal": 0, "build": 1, "dev": 2}
    for (target, kind), dependencies in sorted(
        groups.items(), key=lambda item: (item[0][0] or "", kind_order[item[0][1]])
    ):
        lines.append("")
        lines.extend(render_dependency_group(target, kind, dependencies))

    crate_root = Path(package["manifest_path"]).parent
    binaries = [target for target in package["targets"] if "bin" in target["kind"]]
    for binary in sorted(binaries, key=lambda target: target["name"]):
        path = Path(binary["src_path"]).relative_to(crate_root)
        lines.extend(
            [
                "",
                "[[bin]]",
                f"name = {quote(binary['name'])}",
                f"path = {quote(path.as_posix())}",
            ]
        )

    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--check", action="store_true", help="check that Cargo.toml is up to date"
    )
    parser.add_argument(
        "--skip-lockfile",
        action="store_true",
        help="do not regenerate Cargo.lock",
    )
    args = parser.parse_args()

    ensure_generated_links(args.check)
    revision = upstream_revision()
    generated_manifest = generate_manifest(revision)
    current_manifest = MANIFEST.read_text() if MANIFEST.exists() else ""

    if args.check:
        if current_manifest != generated_manifest:
            sys.stderr.write(
                "Cargo.toml is stale; run `python3 scripts/generate-manifest.py`\n"
            )
            raise SystemExit(1)
        return

    if current_manifest != generated_manifest:
        MANIFEST.write_text(generated_manifest)

    if not args.skip_lockfile:
        subprocess.run(["cargo", "generate-lockfile"], cwd=ROOT, check=True)


if __name__ == "__main__":
    main()
