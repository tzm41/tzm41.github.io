"""Content-hash cache-busting helper for static HTML pages and the root Service Worker.

Computes 8-character SHA-256 content hashes for local CSS/JS assets (including the
transitive local ES-module import graph for `<script type="module">` entries) and
synchronizes `?v=<hash>` query strings across:
  - index.html
  - briefing/index.html
  - weekly/index.html
  - bookmarks/index.html
  - sw.js (`PRECACHE_URLS` and deterministic `SW_VERSION`)

Strictly preserves `<!-- og:start -->...<!-- og:end -->` blocks and never rewrites
external URLs, `og:image`, `twitter:image`, or icon links without `?v=`.

Usage:
  python3 -m scripts.common.bump_assets            # update in place
  python3 -m scripts.common.bump_assets --dry-run  # preview changes without writing
  python3 -m scripts.common.bump_assets --check    # exit 1 if any asset version is stale
"""

from __future__ import annotations

import argparse
import hashlib
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

HTML_FILES = (
    "index.html",
    "briefing/index.html",
    "weekly/index.html",
    "bookmarks/index.html",
    "transit/index.html",
    "genshin/index.html",
)
SW_FILE = "sw.js"

OG_BLOCK_RE = re.compile(r"(<!--\s*og:start\s*-->.*?<!--\s*og:end\s*-->)", re.DOTALL)
HTML_ASSET_RE = re.compile(
    r"""(?P<prefix><(?:link|script)\b[^>]*?\b(?:href|src)=["'])(?P<path>(?:\.\.?/|/)[^"'?]+\.(?:css|js))\?v=(?P<ver>[^"']+)(?P<suffix>["'])""",
    re.IGNORECASE,
)
SW_PRECACHE_ITEM_RE = re.compile(
    r"""(?P<quote>["'])(?P<path>/[^"'?]+\.(?:css|js))\?v=(?P<ver>[^"']+)(?P=quote)"""
)
SW_VERSION_RE = re.compile(r"""(?P<prefix>const\s+SW_VERSION\s*=\s*["'])(?P<ver>[^"']+)(?P<suffix>["'];)""")

# Matches static `import ... from "./foo.js"`, `export ... from "./foo.js"`, and dynamic `import("./foo.js")`
JS_LOCAL_IMPORT_RE = re.compile(
    r"""(?:(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?|import\s*\(\s*)(?P<q>["'])(?P<spec>\.\.?/[^"'?]+\.js)(?P=q)"""
)


def _sha256_8(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:8]


def collect_js_module_graph(entry_file: Path, repo_root: Path = REPO_ROOT) -> list[Path]:
    """Return sorted transitive closure of local `.js` files imported by `entry_file`."""
    visited: set[Path] = set()
    stack: list[Path] = [entry_file.resolve()]
    root_resolved = repo_root.resolve()

    while stack:
        current = stack.pop()
        if current in visited or not current.is_file():
            continue
        try:
            current.relative_to(root_resolved)
        except ValueError:
            continue
        visited.add(current)

        try:
            text = current.read_text(encoding="utf-8")
        except OSError:
            continue

        for match in JS_LOCAL_IMPORT_RE.finditer(text):
            spec = match.group("spec")
            target = (current.parent / spec).resolve()
            if target not in visited and target.is_file():
                stack.append(target)

    return sorted(visited)


def compute_asset_hash(asset_path: Path, *, is_module_graph: bool = False, repo_root: Path = REPO_ROOT) -> str:
    """Compute an 8-char SHA-256 content hash for a CSS or JS file (or JS module graph)."""
    resolved = asset_path.resolve()
    if not resolved.is_file():
        raise FileNotFoundError(f"Referenced asset not found: {asset_path}")

    if not is_module_graph or resolved.suffix.lower() != ".js":
        return _sha256_8(resolved.read_bytes())

    hasher = hashlib.sha256()
    root_resolved = repo_root.resolve()
    for dep in collect_js_module_graph(resolved, repo_root=repo_root):
        rel = dep.relative_to(root_resolved).as_posix().encode("utf-8")
        hasher.update(rel)
        hasher.update(b"\0")
        hasher.update(dep.read_bytes())
        hasher.update(b"\0")
    return hasher.hexdigest()[:8]


def _resolve_asset_path(base_file: Path, raw_ref: str, repo_root: Path = REPO_ROOT) -> Path:
    if raw_ref.startswith("/"):
        return (repo_root / raw_ref.lstrip("/")).resolve()
    return (base_file.parent / raw_ref).resolve()


def _rewrite_html_chunk(chunk: str, html_path: Path, repo_root: Path, changes: list[str]) -> str:
    def _replace(match: re.Match[str]) -> str:
        prefix = match.group("prefix")
        rel_ref = match.group("path")
        old_ver = match.group("ver")
        suffix = match.group("suffix")

        is_module = 'type="module"' in prefix.lower() or "type='module'" in prefix.lower()
        target = _resolve_asset_path(html_path, rel_ref, repo_root=repo_root)
        new_ver = compute_asset_hash(target, is_module_graph=is_module, repo_root=repo_root)

        if old_ver != new_ver:
            changes.append(f"  {rel_ref}: ?v={old_ver} -> ?v={new_ver}")
        return f"{prefix}{rel_ref}?v={new_ver}{suffix}"

    return HTML_ASSET_RE.sub(_replace, chunk)


def compute_updated_html(html_path: Path, repo_root: Path = REPO_ROOT) -> tuple[str, list[str]]:
    """Return updated HTML contents and a list of human-readable change lines, preserving OG blocks."""
    original = html_path.read_text(encoding="utf-8")
    changes: list[str] = []

    parts = OG_BLOCK_RE.split(original)
    out_parts: list[str] = []
    for idx, part in enumerate(parts):
        # Odd indices are captured `<!-- og:start -->...<!-- og:end -->` blocks; never touch them.
        if idx % 2 == 1:
            out_parts.append(part)
        else:
            out_parts.append(_rewrite_html_chunk(part, html_path, repo_root, changes))

    return "".join(out_parts), changes


def compute_updated_sw(sw_path: Path, updated_html_map: dict[str, str], repo_root: Path = REPO_ROOT) -> tuple[str, list[str]]:
    """Synchronize `PRECACHE_URLS` hashes and compute a deterministic `SW_VERSION`."""
    original = sw_path.read_text(encoding="utf-8")
    changes: list[str] = []

    def _replace_precache(match: re.Match[str]) -> str:
        quote = match.group("quote")
        rel_ref = match.group("path")
        old_ver = match.group("ver")
        target = _resolve_asset_path(sw_path, rel_ref, repo_root=repo_root)
        new_ver = compute_asset_hash(target, is_module_graph=False, repo_root=repo_root)
        if old_ver != new_ver:
            changes.append(f"  PRECACHE {rel_ref}: ?v={old_ver} -> ?v={new_ver}")
        return f"{quote}{rel_ref}?v={new_ver}{quote}"

    step1 = SW_PRECACHE_ITEM_RE.sub(_replace_precache, original)

    # Compute deterministic SW_VERSION from updated HTML shells + updated sw.js body (excluding SW_VERSION value)
    # + all local JS entry module graphs so any CSS, HTML, JS, or SW edit rotates SW caches cleanly.
    version_hasher = hashlib.sha256()
    stripped_sw = SW_VERSION_RE.sub(r"\g<prefix>__SW_VERSION__\g<suffix>", step1, count=1)
    version_hasher.update(b"sw.js\0" + stripped_sw.encode("utf-8") + b"\0")
    for rel_html in sorted(updated_html_map):
        version_hasher.update(rel_html.encode("utf-8") + b"\0" + updated_html_map[rel_html].encode("utf-8") + b"\0")
    new_sw_version = f"v-{version_hasher.hexdigest()[:8]}"

    def _replace_version(match: re.Match[str]) -> str:
        old_ver = match.group("ver")
        if old_ver != new_sw_version:
            changes.append(f"  SW_VERSION: {old_ver} -> {new_sw_version}")
        return f"{match.group('prefix')}{new_sw_version}{match.group('suffix')}"

    step2 = SW_VERSION_RE.sub(_replace_version, step1, count=1)
    return step2, changes


def run_bump(*, repo_root: Path = REPO_ROOT, dry_run: bool = False, check: bool = False) -> int:
    """Bump asset versions across HTML pages and `sw.js`. Returns process exit code."""
    any_changes = False
    updated_html_map: dict[str, str] = {}
    pending_writes: list[tuple[Path, str, str, list[str]]] = []

    for rel_html in HTML_FILES:
        html_path = repo_root / rel_html
        if not html_path.is_file():
            continue
        new_text, changes = compute_updated_html(html_path, repo_root=repo_root)
        updated_html_map[rel_html] = new_text
        if changes:
            any_changes = True
            pending_writes.append((html_path, rel_html, new_text, changes))

    sw_path = repo_root / SW_FILE
    if sw_path.is_file():
        new_sw, sw_changes = compute_updated_sw(sw_path, updated_html_map, repo_root=repo_root)
        if sw_changes:
            any_changes = True
            pending_writes.append((sw_path, SW_FILE, new_sw, sw_changes))

    if not any_changes:
        print("All asset versions and SW_VERSION are up to date.")
        return 0

    for path, rel_label, new_text, changes in pending_writes:
        prefix = "[stale]" if check else ("[dry-run]" if dry_run else "[updated]")
        print(f"{prefix} {rel_label}")
        for line in changes:
            print(line)
        if not dry_run and not check:
            path.write_text(new_text, encoding="utf-8")

    if check:
        print("\nAsset versions are out of date. Run: python3 -m scripts.common.bump_assets")
        return 1
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Content-hash cache-busting helper for static assets and sw.js.")
    parser.add_argument("--dry-run", action="store_true", help="Preview changes without modifying files.")
    parser.add_argument("--check", action="store_true", help="Exit with code 1 if any asset version is stale.")
    args = parser.parse_args(argv)
    return run_bump(dry_run=args.dry_run, check=args.check)


if __name__ == "__main__":
    sys.exit(main())
