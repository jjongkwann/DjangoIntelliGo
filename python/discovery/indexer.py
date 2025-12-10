from __future__ import annotations

import ast
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Set, Tuple

from .utils import (
    find_manage_py,
    find_module_file,
    find_template_dirs,
    index_templates,
    module_name_from_file,
    parse_ast,
    read_text_safe,
)
from .resolvers import UrlEntry, ViewInfo, index_views_in_file, parse_url_entries_from_module, resolve_module_and_obj


@dataclass
class TemplateMapping:
    name: str
    files: List[str]


@dataclass
class UrlPatternInfo:
    route: Optional[str]
    name: Optional[str]
    module: str
    filepath: str
    lineno: int
    view_dotted: Optional[str]
    view_resolved: Optional[str]  # fully qualified (module.qualname)
    templates: List[str] = field(default_factory=list)


@dataclass
class IndexResult:
    url_patterns: List[UrlPatternInfo]
    views: Dict[str, ViewInfo]  # key = module.qualname
    templates: Dict[str, TemplateMapping]
    edges: List[Tuple[str, str, str]]  # (kind, src, dst) e.g., ("url->view", url_key, view_key)

    def to_dict(self) -> Dict:
        return {
            "url_patterns": [asdict(u) for u in self.url_patterns],
            "views": {k: asdict(v) for k, v in self.views.items()},
            "templates": {k: asdict(v) for k, v in self.templates.items()},
            "edges": list(self.edges),
        }


def _parse_settings_module_from_manage_py(path: Path) -> Optional[str]:
    """Try to parse DJANGO_SETTINGS_MODULE from manage.py."""
    src = read_text_safe(path)
    tree = parse_ast(src, filename=str(path))
    settings: Optional[str] = None
    for n in ast.walk(tree):
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute):
            if n.func.attr == "setdefault" and isinstance(n.func.value, ast.Attribute):
                # os.environ.setdefault("DJANGO_SETTINGS_MODULE", "proj.settings")
                if isinstance(n.func.value.value, ast.Name) and n.func.value.value.id == "os":
                    if n.func.value.attr == "environ" and len(n.args) >= 2:
                        key = n.args[0]
                        val = n.args[1]
                        if isinstance(key, ast.Constant) and key.value == "DJANGO_SETTINGS_MODULE":
                            if isinstance(val, ast.Constant) and isinstance(val.value, str):
                                settings = val.value
    return settings


def _guess_project_url_module_from_settings(settings_module: str) -> str:
    # Common: "project.settings" -> "project.urls"
    parts = settings_module.split(".")
    if parts and parts[-1].startswith("settings"):
        return ".".join(parts[:-1] + ["urls"])
    # Fallback: assume sibling module named 'urls'
    return ".".join(parts + ["urls"]) if parts else "urls"


def _gather_entry_url_modules(project_root: Path) -> List[Tuple[str, Path]]:
    # 1) Try manage.py -> settings -> urls module
    mod_list: List[Tuple[str, Path]] = []
    manage = find_manage_py(project_root)
    if manage:
        settings = _parse_settings_module_from_manage_py(manage)
        if settings:
            url_mod = _guess_project_url_module_from_settings(settings)
            f = find_module_file(project_root, url_mod)
            if f:
                mod_list.append((url_mod, f))
    # 2) Fallback: any urls.py under project root
    if not mod_list:
        for p in project_root.rglob("urls.py"):
            # ignore irrelevant directories
            if any(part in (".git", "node_modules", "dist", "build", "out") for part in p.parts):
                continue
            mod_list.append((module_name_from_file(project_root, p), p))
    return mod_list


def _index_views_for_modules(project_root: Path, modules: Set[str]) -> Dict[str, ViewInfo]:
    indexed: Dict[str, ViewInfo] = {}
    for mod in modules:
        file = find_module_file(project_root, mod)
        if not file:
            continue
        views = index_views_in_file(str(project_root), str(file), mod)
        for qual, info in views.items():
            indexed[f"{mod}.{qual}"] = info
    return indexed


def discover_project(project_root: str, template_roots: Optional[List[str]] = None, max_include_depth: int = 8) -> IndexResult:
    root = Path(project_root)
    entries: List[UrlPatternInfo] = []
    edges: List[Tuple[str, str, str]] = []

    # Determine template search roots and index available template files
    t_roots = [Path(p) for p in (template_roots or [])]
    if not t_roots:
        t_roots = find_template_dirs(root)
    template_index = index_templates([str(p) for p in t_roots])
    templates_map: Dict[str, TemplateMapping] = {k: TemplateMapping(name=k, files=v) for k, v in template_index.items()}

    # Find starting url modules
    todo_modules = _gather_entry_url_modules(root)
    if not todo_modules:
        return IndexResult(url_patterns=[], views={}, templates=templates_map, edges=[])

    # Traverse URL includes recursively
    seen_url_modules: Set[str] = set()
    url_entries: List[Tuple[str, UrlEntry]] = []  # (prefix, entry)

    def walk_urls(mod_name: str, mod_file: Path, prefix: str, depth: int) -> None:
        if depth > max_include_depth:
            return
        if mod_name in seen_url_modules:
            return
        seen_url_modules.add(mod_name)

        for e in parse_url_entries_from_module(str(root), str(mod_file), mod_name):
            if e.include:
                include_mod = e.include
                f = find_module_file(root, include_mod)
                if f:
                    new_prefix = f"{prefix}{e.route or ''}"
                    walk_urls(include_mod, f, new_prefix, depth + 1)
                else:
                    # include target unresolved; record as-is
                    url_entries.append((prefix, e))
            else:
                # For normal pattern, keep entry with prefix
                url_entries.append((prefix, e))

    for mod_name, mod_file in todo_modules:
        walk_urls(mod_name, mod_file, prefix="", depth=0)

    # Collect modules that contain views to index
    view_modules: Set[str] = set()
    for _, e in url_entries:
        if e.view_expr:
            vm, _ = resolve_module_and_obj(e.view_expr)
            if vm:
                view_modules.add(vm)
            else:
                # When no module in view_expr (e.g., "my_view"), assume sibling views module
                # Try to infer from the urls module import pattern is hard here; leave unresolved.
                pass

    indexed_views = _index_views_for_modules(root, view_modules)

    # Build UrlPatternInfo list and link to views + templates
    for prefix, e in url_entries:
        route = e.route or None
        if route and prefix:
            route = f"{prefix}{route}"
        view_dotted = e.view_expr
        view_resolved: Optional[str] = None
        templates: List[str] = []

        if view_dotted:
            vm, obj = resolve_module_and_obj(view_dotted)
            key = f"{vm}.{obj}" if vm else obj
            if key in indexed_views:
                v = indexed_views[key]
                view_resolved = f"{v.module}.{v.qualname}"
                templates = list(v.templates)
                # Graph edges
                url_key = f"{e.module}:{Path(e.filepath).name}:{e.lineno}:{route or '<dynamic>'}"
                edges.append(("url->view", url_key, view_resolved))
                for t in templates:
                    if t in templates_map:
                        edges.append(("view->template", view_resolved, f"{t}"))

        entries.append(
            UrlPatternInfo(
                route=route,
                name=e.name,
                module=e.module,
                filepath=e.filepath,
                lineno=e.lineno,
                view_dotted=view_dotted,
                view_resolved=view_resolved,
                templates=templates,
            )
        )

    return IndexResult(url_patterns=entries, views=indexed_views, templates=templates_map, edges=edges)

