from __future__ import annotations

import ast
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple

from .utils import (
    ImportIndex,
    call_func_name,
    dotted_name_from_expr,
    find_module_file,
    get_constant_str,
    get_list_of_str,
    parse_ast,
    read_text_safe,
    strip_trailing,
)


@dataclass
class ViewInfo:
    module: str
    qualname: str
    filepath: str
    lineno: int
    type: str  # "function" | "class"
    templates: List[str] = field(default_factory=list)


def _extract_templates_from_call(call: ast.Call, import_index: ImportIndex) -> List[str]:
    name = call_func_name(call) or ""
    # Normalize import-resolved name when possible
    resolved = import_index.resolve_expr(call.func)
    if resolved:
        name = resolved
    last = name.rsplit(".", 1)[-1]
    found: List[str] = []
    if last == "render":
        if len(call.args) >= 2:
            s = get_constant_str(call.args[1])
            if s:
                found.append(s)
    elif last == "render_to_response":
        if call.args:
            s = get_constant_str(call.args[0])
            if s:
                found.append(s)
    elif last == "TemplateResponse":
        # TemplateResponse(request, template, ...)
        if len(call.args) >= 2:
            s = get_constant_str(call.args[1])
            if s:
                found.append(s)
    elif last in {"get_template", "select_template"}:
        if call.args:
            s = get_constant_str(call.args[0])
            if s:
                found.append(s)
            else:
                lst = get_list_of_str(call.args[0])
                if lst:
                    found.extend(lst)
    return found


def _collect_templates_in_function(fn: ast.FunctionDef, import_index: ImportIndex) -> List[str]:
    templates: List[str] = []
    for n in ast.walk(fn):
        if isinstance(n, ast.Call):
            templates.extend(_extract_templates_from_call(n, import_index))
    # Deduplicate preserving order
    seen = set()
    uniq: List[str] = []
    for t in templates:
        if t not in seen:
            seen.add(t)
            uniq.append(t)
    return uniq


def _collect_templates_in_class(cls: ast.ClassDef, import_index: ImportIndex) -> List[str]:
    templates: List[str] = []
    # Class attribute: template_name = "..."
    for stmt in cls.body:
        if isinstance(stmt, ast.Assign):
            for target in stmt.targets:
                if isinstance(target, ast.Name) and target.id == "template_name":
                    s = get_constant_str(stmt.value)
                    if s:
                        templates.append(s)
    # Also check methods for render() usage
    for n in ast.walk(cls):
        if isinstance(n, ast.Call):
            templates.extend(_extract_templates_from_call(n, import_index))
    # Dedup
    seen = set()
    uniq: List[str] = []
    for t in templates:
        if t not in seen:
            seen.add(t)
            uniq.append(t)
    return uniq


def index_views_in_file(project_root: str, file_path: str, module_name: str) -> Dict[str, ViewInfo]:
    """Index top-level view functions and classes in a module.

    Returns mapping of qualname -> ViewInfo, where qualname is the function
    name for functions, or class name for class-based views.
    """
    src = read_text_safe(file_path)
    tree = parse_ast(src, filename=file_path)
    import_index = ImportIndex.build(tree, module_name)

    views: Dict[str, ViewInfo] = {}
    for node in tree.body if isinstance(tree, ast.Module) else []:
        if isinstance(node, ast.FunctionDef):
            # Heuristic: consider any top-level function a candidate view.
            qual = node.name
            templates = _collect_templates_in_function(node, import_index)
            views[qual] = ViewInfo(
                module=module_name,
                qualname=qual,
                filepath=file_path,
                lineno=getattr(node, "lineno", 1),
                type="function",
                templates=templates,
            )
        elif isinstance(node, ast.ClassDef):
            # Heuristic: class name ends with 'View' or has method as_view in use.
            is_view_like = node.name.endswith("View") or True
            if is_view_like:
                qual = node.name
                templates = _collect_templates_in_class(node, import_index)
                views[qual] = ViewInfo(
                    module=module_name,
                    qualname=qual,
                    filepath=file_path,
                    lineno=getattr(node, "lineno", 1),
                    type="class",
                    templates=templates,
                )
    return views


@dataclass
class UrlEntry:
    module: str
    filepath: str
    lineno: int
    route: Optional[str]
    name: Optional[str]
    view_expr: Optional[str]  # dotted expression if available
    include: Optional[str]  # dotted module for include()


def _is_url_call_of(call: ast.Call, names: Tuple[str, ...]) -> bool:
    fn = call_func_name(call) or ""
    last = fn.rsplit(".", 1)[-1]
    return last in names


def _extract_url_list_nodes(tree: ast.AST) -> List[ast.AST]:
    nodes: List[ast.AST] = []
    for n in ast.walk(tree):
        # urlpatterns = [ ... ]
        if isinstance(n, ast.Assign):
            for t in n.targets:
                if isinstance(t, ast.Name) and t.id == "urlpatterns":
                    if isinstance(n.value, (ast.List, ast.Tuple)):
                        nodes.extend(n.value.elts)
        # urlpatterns += [ ... ]
        if isinstance(n, ast.AugAssign) and isinstance(n.target, ast.Name) and n.target.id == "urlpatterns":
            if isinstance(n.value, (ast.List, ast.Tuple)):
                nodes.extend(n.value.elts)
    return nodes


def parse_url_entries_from_module(project_root: str, file_path: str, module_name: str) -> List[UrlEntry]:
    src = read_text_safe(file_path)
    tree = parse_ast(src, filename=file_path)
    import_index = ImportIndex.build(tree, module_name)
    entries: List[UrlEntry] = []

    def handle_call(node: ast.Call) -> None:
        if _is_url_call_of(node, ("path", "re_path", "url")):
            route: Optional[str] = None
            name: Optional[str] = None
            view_expr: Optional[str] = None
            include_target: Optional[str] = None
            if node.args:
                route = get_constant_str(node.args[0])
            # Second arg is view
            if len(node.args) >= 2:
                second = node.args[1]
                if isinstance(second, ast.Call) and _is_url_call_of(second, ("include",)):
                    # path('prefix/', include('pkg.urls'))
                    if second.args:
                        a0 = second.args[0]
                        s = get_constant_str(a0)
                        if s:
                            include_target = s
                        elif isinstance(a0, (ast.List, ast.Tuple)) and a0.elts:
                            s2 = get_constant_str(a0.elts[0])
                            if s2:
                                include_target = s2
                else:
                    view_expr = import_index.resolve_expr(second) or dotted_name_from_expr(second)
                    # If call is Class.as_view(), strip the trailing method to point to class
                    if view_expr and view_expr.endswith(".as_view"):
                        view_expr = strip_trailing(view_expr, ".as_view")
            # name kwarg
            for kw in node.keywords:
                if kw.arg == "name":
                    name = get_constant_str(kw.value)
            entries.append(
                UrlEntry(
                    module=module_name,
                    filepath=file_path,
                    lineno=getattr(node, "lineno", 1),
                    route=route,
                    name=name,
                    view_expr=view_expr,
                    include=include_target,
                )
            )
        elif _is_url_call_of(node, ("include",)):
            target: Optional[str] = None
            if node.args:
                # include("pkg.urls") or include(("pkg.urls", app_name))
                a0 = node.args[0]
                s = get_constant_str(a0)
                if s:
                    target = s
                elif isinstance(a0, (ast.List, ast.Tuple)) and a0.elts:
                    s2 = get_constant_str(a0.elts[0])
                    if s2:
                        target = s2
            entries.append(
                UrlEntry(
                    module=module_name,
                    filepath=file_path,
                    lineno=getattr(node, "lineno", 1),
                    route=None,
                    name=None,
                    view_expr=None,
                    include=target,
                )
            )

    for node in _extract_url_list_nodes(tree):
        if isinstance(node, ast.Call):
            handle_call(node)
        elif isinstance(node, (ast.List, ast.Tuple)):
            for elt in node.elts:
                if isinstance(elt, ast.Call):
                    handle_call(elt)
    return entries


def resolve_module_and_obj(dotted: str) -> Tuple[str, str]:
    parts = dotted.split(".")
    if len(parts) <= 1:
        return "", dotted
    return ".".join(parts[:-1]), parts[-1]
