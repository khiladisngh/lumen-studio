from __future__ import annotations

import ast
import re
from collections.abc import Iterable, Iterator
from pathlib import Path

from lumen_studio.domain.types import AI_ATTRIBUTION_RE

REPO_ROOT = Path(__file__).resolve().parents[2]
CORE_DIRS = (REPO_ROOT / "src" / "lumen_studio", REPO_ROOT / "src" / "lumen_node")
PLUGINS_DIR = REPO_ROOT / "plugins"
DRIVER_ROOTS = frozenset({"alembic", "fastapi", "fastmcp", "psycopg", "sqlalchemy"})
PLUGIN_ALLOWED_CORE = ("lumen_studio.domain", "lumen_studio.sdk")
NODE_ALLOWED_CORE = ("lumen_studio.domain",)

# Host-specific markers that must never ship in the public repo: private CGNAT/Tailscale
# addresses (100.64.0.0/10), Windows drive paths, and per-user home directories.
_HOST_LEAK_RE = re.compile(
    r"\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b|\bD:\\|\bC:\\Users",
    re.IGNORECASE,
)
_HYGIENE_SUFFIXES = frozenset({".py", ".toml", ".json", ".md", ".yaml", ".yml"})
_ATTRIBUTION_REGEX_FILE = "src/lumen_studio/domain/types.py"
# Provider routing tables must name the providers they bill; these identifiers never reach
# public copy. Each exemption is scoped to one file and the exact provider tokens it routes.
_PROVIDER_ROUTING_TOKENS: dict[str, frozenset[str]] = {
    "src/lumen_studio/infra/agents/mode_a.py": frozenset({"anthropic", "openai"}),
    "src/lumen_studio/infra/agents/mode_b.py": frozenset({"claude"}),
    "src/lumen_studio/infra/agents/router.py": frozenset({"claude", "gemini", "openai"}),
}


def _py_files(root: Path) -> list[Path]:
    return sorted(p for p in root.rglob("*.py") if "__pycache__" not in p.parts)


def _rel(path: Path) -> str:
    return path.relative_to(REPO_ROOT).as_posix()


def _imports(py_file: Path) -> Iterator[tuple[int, str]]:
    """Yield (line, dotted target) for absolute imports; `from a import b` yields `a.b`."""
    tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                yield node.lineno, alias.name
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            for alias in node.names:
                yield node.lineno, f"{node.module}.{alias.name}"


def _under(module: str, roots: Iterable[str]) -> bool:
    return any(module == root or module.startswith(f"{root}.") for root in roots)


def _plugin_packages() -> dict[str, Path]:
    """Map each concrete plugin import package to its source dir, discovered from disk."""
    return {init.parent.name: init.parent for init in PLUGINS_DIR.glob("*/src/*/__init__.py")}


def test_plugin_packages_are_discovered_dynamically() -> None:
    packages = _plugin_packages()
    assert {"lumen_int_social", "lumen_studio_faceless"} <= packages.keys()
    assert all(_py_files(src) for src in packages.values())


def test_core_never_imports_concrete_plugins() -> None:
    plugin_roots = _plugin_packages().keys()
    violations = [
        f"{_rel(py_file)}:{line} imports {module}"
        for core_dir in CORE_DIRS
        for py_file in _py_files(core_dir)
        for line, module in _imports(py_file)
        if _under(module, plugin_roots)
    ]
    assert violations == []


def test_plugins_import_only_domain_and_sdk_from_core() -> None:
    packages = _plugin_packages()
    violations: list[str] = []
    for own_package, src_dir in packages.items():
        foreign_plugins = packages.keys() - {own_package}
        forbidden = DRIVER_ROOTS | foreign_plugins | {"lumen_node"}
        for py_file in _py_files(src_dir):
            for line, module in _imports(py_file):
                core_leak = _under(module, ("lumen_studio",)) and not _under(
                    module, PLUGIN_ALLOWED_CORE
                )
                if core_leak or _under(module, forbidden):
                    violations.append(f"{_rel(py_file)}:{line} imports {module}")
    assert violations == []


def test_lumen_node_imports_only_domain_and_no_server_drivers() -> None:
    node_dir = REPO_ROOT / "src" / "lumen_node"
    violations = [
        f"{_rel(py_file)}:{line} imports {module}"
        for py_file in _py_files(node_dir)
        for line, module in _imports(py_file)
        if _under(module, DRIVER_ROOTS)
        or (_under(module, ("lumen_studio",)) and not _under(module, NODE_ALLOWED_CORE))
    ]
    assert len(_py_files(node_dir)) > 1
    assert violations == []


def _attribution_regex_lines(text: str) -> set[int]:
    """Line numbers of the `AI_ATTRIBUTION_RE = re.compile(...)` definition block."""
    lines = text.splitlines()
    start = next(i for i, line in enumerate(lines, 1) if line.startswith("AI_ATTRIBUTION_RE ="))
    end = next(i for i, line in enumerate(lines, 1) if i > start and line.startswith(")"))
    return set(range(start, end + 1))


def test_public_repo_hygiene_has_no_host_leaks_or_attribution() -> None:
    for exempt in (_ATTRIBUTION_REGEX_FILE, *_PROVIDER_ROUTING_TOKENS):
        assert (REPO_ROOT / exempt).is_file(), f"stale hygiene exemption: {exempt}"

    scanned = sorted(
        path
        for root in (REPO_ROOT / "src", PLUGINS_DIR)
        for path in root.rglob("*")
        if path.suffix in _HYGIENE_SUFFIXES and "__pycache__" not in path.parts
    )
    assert len(scanned) > 10

    violations: list[str] = []
    for path in scanned:
        rel = _rel(path)
        text = path.read_text(encoding="utf-8")
        regex_lines = _attribution_regex_lines(text) if rel == _ATTRIBUTION_REGEX_FILE else set()
        allowed_tokens = _PROVIDER_ROUTING_TOKENS.get(rel, frozenset())
        for lineno, line in enumerate(text.splitlines(), 1):
            violations.extend(
                f"{rel}:{lineno} host leak {m!r}" for m in _HOST_LEAK_RE.findall(line)
            )
            if lineno in regex_lines:
                continue
            violations.extend(
                f"{rel}:{lineno} attribution {m.group(0)!r}"
                for m in AI_ATTRIBUTION_RE.finditer(line)
                if m.group(0).lower() not in allowed_tokens
            )
    assert violations == []
