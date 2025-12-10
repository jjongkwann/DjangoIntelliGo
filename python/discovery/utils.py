from __future__ import annotations

import ast
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterable, Iterator, List, Optional, Sequence, Tuple, Union


# ----------------------
# Filesystem / Path utils
# ----------------------

IGNORED_DIRS = {".git", "node_modules", "dist", "build", "out", ".venv", "venv", "__pycache__"}


def is_ignored_dir(name: str) -> bool:
    return name in IGNORED_DIRS or name.startswith(".") and name not in {".", ".."}


def read_text_safe(path: Union[str, os.PathLike[str]], encoding: str = "utf-8") -> str:
    p = Path(path)
    try:
        return p.read_text(encoding=encoding)
    except Exception:
        return ""


def iter_python_files(root: Union[str, os.PathLike[str]]) -> Iterator[Path]:
    root_path = Path(root)
    for dirpath, dirnames, filenames in os.walk(root_path):
        # prune ignored directories in-place
        dirnames[:] = [d for d in dirnames if not is_ignored_dir(d)]
        for fn in filenames:
            if fn.endswith(".py"):
                yield Path(dirpath, fn)


def iter_files_named(root: Union[str, os.PathLike[str]], name: str) -> Iterator[Path]:
    root_path = Path(root)
    for dirpath, dirnames, filenames in os.walk(root_path):
        dirnames[:] = [d for d in dirnames if not is_ignored_dir(d)]
        if name in filenames:
            yield Path(dirpath, name)


def find_manage_py(root: Union[str, os.PathLike[str]]) -> Optional[Path]:
    for p in iter_files_named(root, "manage.py"):
        return p
    return None


def safe_relpath(path: Union[str, os.PathLike[str]], start: Union[str, os.PathLike[str]]) -> str:
    try:
        return os.path.relpath(str(path), str(start))
    except Exception:
        return str(path)


def module_name_from_file(project_root: Union[str, os.PathLike[str]], file_path: Union[str, os.PathLike[str]]) -> str:
    root = Path(project_root).resolve()
    p = Path(file_path).resolve()
    try:
        rel = p.relative_to(root)
    except Exception:
        return p.stem
    # Remove suffix .py
    parts = list(rel.parts)
    if parts[-1].endswith(".py"):
        parts[-1] = parts[-1][:-3]
    # Remove leading empty/invalid parts
    parts = [x for x in parts if x not in ("", ".")]
    return ".".join(parts)


def find_module_file(project_root: Union[str, os.PathLike[str]], module: str) -> Optional[Path]:
    # Convert dotted module to path
    root = Path(project_root)
    # Try <module>.py then <module>/__init__.py relative to project root
    candidate = root.joinpath(*module.split("."))
    py = candidate.with_suffix(".py")
    if py.exists():
        return py
    init_py = candidate / "__init__.py"
    if init_py.exists():
        return init_py
    # Fallback: search for matching tail path anywhere under root
    tail = Path(*module.split("."))
    for f in iter_python_files(root):
        try:
            if f.name == tail.name + ".py" and "/".join(f.parts[-len(tail.parts) :]) in (
                str(tail) + ".py",
                str(tail / "__init__.py"),
            ):
                return f
        except Exception:
            continue
    return None


def find_template_dirs(root: Union[str, os.PathLike[str]]) -> List[Path]:
    roots: List[Path] = []
    for dirpath, dirnames, _ in os.walk(root):
        dirnames[:] = [d for d in dirnames if not is_ignored_dir(d)]
        if "templates" in dirnames:
            roots.append(Path(dirpath) / "templates")
    return roots


def index_templates(roots: Sequence[Union[str, os.PathLike[str]]], exts: Sequence[str] | None = None) -> Dict[str, List[str]]:
    exts = list(exts or [".html", ".htm", ".txt", ".xml", ".jinja", ".j2"])
    mapping: Dict[str, List[str]] = {}
    for root in roots:
        r = Path(root)
        if not r.exists():
            continue
        for dirpath, dirnames, filenames in os.walk(r):
            dirnames[:] = [d for d in dirnames if not is_ignored_dir(d)]
            for fn in filenames:
                if any(fn.endswith(ext) for ext in exts):
                    full = Path(dirpath) / fn
                    rel = full.relative_to(r)
                    key = str(rel).replace(os.sep, "/")
                    mapping.setdefault(key, []).append(str(full))
    return mapping


# ----------------------
# AST helpers
# ----------------------


def parse_ast(source: str, filename: str = "<unknown>") -> ast.AST:
    try:
        return ast.parse(source, filename=filename)
    except SyntaxError:
        # Be tolerant to syntax errors; return empty module
        m = ast.Module(body=[], type_ignores=[])  # type: ignore[call-arg]
        return m


def get_constant_str(node: ast.AST) -> Optional[str]:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.Str):  # py<3.8 compat patterns
        return node.s
    return None


def get_list_of_str(node: ast.AST) -> Optional[List[str]]:
    if isinstance(node, (ast.List, ast.Tuple, ast.Set)):
        vals: List[str] = []
        for elt in node.elts:
            s = get_constant_str(elt)
            if s is None:
                return None
            vals.append(s)
        return vals
    return None


def dotted_name_from_expr(expr: ast.expr) -> Optional[str]:
    if isinstance(expr, ast.Name):
        return expr.id
    if isinstance(expr, ast.Attribute):
        base = dotted_name_from_expr(expr.value)
        if base:
            return f"{base}.{expr.attr}"
        return expr.attr
    if isinstance(expr, ast.Call):
        # We sometimes want the callee name when expr is call (e.g., MyView.as_view())
        return dotted_name_from_expr(expr.func)
    return None


def call_func_name(call: ast.Call) -> Optional[str]:
    return dotted_name_from_expr(call.func)


def strip_trailing(name: str, suffix: str) -> str:
    return name[: -len(suffix)] if name.endswith(suffix) else name


@dataclass
class ImportBinding:
    # Maps a name in local scope (identifier visible in module) to a dotted target.
    local: str
    target: str


class ImportIndex:
    def __init__(self, module_name: str) -> None:
        self.module_name = module_name
        self.bindings: Dict[str, str] = {}

    @staticmethod
    def _resolve_relative(base_module: str, module: Optional[str], level: int) -> str:
        if level <= 0:
            return module or ""
        base_parts = base_module.split(".")
        if level > len(base_parts):
            return module or ""
        prefix = ".".join(base_parts[: -level])
        return f"{prefix}.{module}" if module else prefix

    def visit(self, node: ast.AST) -> None:
        if isinstance(node, ast.ImportFrom):
            mod = node.module
            if node.level:
                mod = self._resolve_relative(self.module_name, mod, node.level)
            for alias in node.names:
                local = alias.asname or alias.name
                target = f"{mod}.{alias.name}" if mod else alias.name
                self.bindings[local] = target
        elif isinstance(node, ast.Import):
            for alias in node.names:
                local = alias.asname or alias.name.split(".")[0]
                self.bindings[local] = alias.name

    @classmethod
    def build(cls, tree: ast.AST, module_name: str) -> "ImportIndex":
        idx = cls(module_name)
        for n in ast.walk(tree):
            if isinstance(n, (ast.Import, ast.ImportFrom)):
                idx.visit(n)
        return idx

    def resolve_expr(self, expr: ast.expr) -> Optional[str]:
        # Resolve dotted references that may start with a bound import name
        dotted = dotted_name_from_expr(expr)
        if dotted is None:
            return None
        head, _, tail = dotted.partition(".")
        target = self.bindings.get(head)
        if target:
            return f"{target}.{tail}" if tail else target
        return dotted

