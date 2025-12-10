#!/usr/bin/env python3
import json
import os
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

# Internal discovery package for static indexing
try:
    from discovery import discover_project  # type: ignore
    from discovery.utils import (
        ImportIndex,
        dotted_name_from_expr,
        find_module_file,
        get_constant_str,
        module_name_from_file,
        parse_ast,
        strip_trailing,
    )
except Exception:
    # Lazy import errors will be surfaced when methods are called
    discover_project = None  # type: ignore[assignment]
    parse_ast = None  # type: ignore[assignment]
    module_name_from_file = None  # type: ignore[assignment]
    ImportIndex = None  # type: ignore[assignment]
    dotted_name_from_expr = None  # type: ignore[assignment]
    strip_trailing = None  # type: ignore[assignment]
    get_constant_str = None  # type: ignore[assignment]
    find_module_file = None  # type: ignore[assignment]


def run_manage_help_commands(cwd: str) -> List[str]:
    """Run `manage.py help --commands` and return a list of commands."""
    cmd = [sys.executable, "manage.py", "help", "--commands"]
    try:
        proc = subprocess.run(
            cmd,
            cwd=cwd,
            capture_output=True,
            text=True,
            check=False,
        )
    except Exception as e:
        raise RuntimeError(f"Failed to run {' '.join(cmd)}: {e}")

    output = proc.stdout or proc.stderr or ""
    if proc.returncode != 0 and not output:
        raise RuntimeError(f"Command exited with {proc.returncode}")

    commands: List[str] = []
    for line in output.splitlines():
        line = line.strip()
        if not line:
            continue
        # Skip headers like: "Available subcommands:" or "[django]"
        if line.endswith(":"):
            continue
        if line.startswith("[") and line.endswith("]"):
            continue
        # Basic word token (avoid wrapping text lines)
        if " " in line or "\t" in line:
            # Some Django versions print: "  command  app"; take first column
            line = line.split()[0]
        if line and line not in commands:
            commands.append(line)
    return commands


def run_manage_help_for_command(cwd: str, command: str) -> List[Dict[str, Any]]:
    """Run `manage.py <command> --help` and parse options.

    Returns a list of option objects: {"flags": ["-v", "--verbosity"], "help": "..."}
    """
    cmd = [sys.executable, "manage.py", command, "--help"]
    try:
        proc = subprocess.run(
            cmd,
            cwd=cwd,
            capture_output=True,
            text=True,
            check=False,
        )
    except Exception as e:
        raise RuntimeError(f"Failed to run {' '.join(cmd)}: {e}")

    output = proc.stdout or proc.stderr or ""
    if proc.returncode != 0 and not output:
        raise RuntimeError(f"Command exited with {proc.returncode}")

    options: List[Dict[str, Any]] = []
    for raw in output.splitlines():
        line = raw.rstrip()
        # Typical argparse option lines start with spaces then dashes
        stripped = line.lstrip()
        if not stripped.startswith("-"):
            continue
        # Extract flag sequence and trailing help
        # e.g. "  -v, --verbosity VERBOSITY  Verbosity level"
        # Split around two or more spaces to separate flags and help
        parts = [p for p in stripped.split("  ") if p]
        if not parts:
            continue
        flags_part = parts[0]
        help_part = "".join(parts[1:]).strip()
        flags = [f.strip() for f in flags_part.split(",") if f.strip()]
        # Remove metavar from long flags: "--verbosity VERBOSITY" -> "--verbosity"
        clean_flags = []
        for f in flags:
            f = f.strip()
            # Take only the first token until space
            clean_flags.append(f.split()[0])
        if clean_flags:
            options.append({"flags": clean_flags, "help": help_part})
    return options


def json_reply(result: Any = None, error: Dict[str, Any] | None = None, id_: Any | None = None) -> str:
    msg: Dict[str, Any] = {"jsonrpc": "2.0", "id": id_}
    if error is not None:
        msg["error"] = error
    else:
        msg["result"] = result
    return json.dumps(msg, ensure_ascii=False)


# ----------------------
# In-memory project index cache
# ----------------------

_INDEX_CACHE: Dict[str, Dict[str, Any]] = {}


def _ensure_discovery_available() -> None:
    if discover_project is None:
        raise RuntimeError("discovery module is unavailable")


def _index_project(cwd: str, template_roots: Optional[List[str]] = None, max_include_depth: int = 8) -> Dict[str, Any]:
    _ensure_discovery_available()
    if not Path(cwd).exists():
        raise ValueError(f"cwd does not exist: {cwd}")
    idx = discover_project(str(Path(cwd).resolve()), template_roots=template_roots, max_include_depth=max_include_depth)
    data = idx.to_dict()
    _INDEX_CACHE[str(Path(cwd).resolve())] = data
    return data


def _get_or_index(cwd: str) -> Dict[str, Any]:
    key = str(Path(cwd).resolve())
    if key in _INDEX_CACHE:
        return _INDEX_CACHE[key]
    return _index_project(cwd)


def _find_best_node_at(tree, line: int, ch: int):
    # Find the smallest AST node that spans the given position.
    best = None
    best_span = None  # type: Optional[Tuple[Tuple[int,int], Tuple[int,int]]]
    for n in getattr(tree, "body", []) if hasattr(tree, "body") else []:
        pass
    for n in _walk_with_positions(tree):
        span = _node_span(n)
        if span and _pos_in_span((line, ch), span):
            if best_span is None or _span_smaller(span, best_span):
                best = n
                best_span = span
    return best


def _walk_with_positions(tree):
    import ast

    for n in ast.walk(tree):
        if hasattr(n, "lineno") and hasattr(n, "col_offset"):
            yield n


def _node_span(n) -> Optional[Tuple[Tuple[int, int], Tuple[int, int]]]:
    start = (getattr(n, "lineno", None), getattr(n, "col_offset", None))
    end = (getattr(n, "end_lineno", None), getattr(n, "end_col_offset", None))
    if None in start or None in end:
        return None
    return ((int(start[0]), int(start[1])), (int(end[0]), int(end[1])))


def _pos_in_span(pos: Tuple[int, int], span: Tuple[Tuple[int, int], Tuple[int, int]]) -> bool:
    (sl, sc), (el, ec) = span
    (l, c) = pos
    if l < sl or l > el:
        return False
    if l == sl and c < sc:
        return False
    if l == el and c >= ec:
        return False
    return True


def _span_smaller(a, b) -> bool:
    # Prefer shorter spans (tighter node)
    (asl, asc), (ael, aec) = a
    (bsl, bsc), (bel, bec) = b
    alen = (ael - asl) * 1000 + (aec - asc)
    blen = (bel - bsl) * 1000 + (bec - bsc)
    return alen < blen


def _resolve_symbol_at(project_root: str, file_path: str, line: int, ch: int) -> Dict[str, Any]:
    """Resolve a symbol at the given position to a target descriptor.

    Returns a dict with shape: { kind: 'view'|'template'|'unknown', key: str, aux?: any }
    For views, key = 'module.qualname'; for templates, key = template name.
    """
    if parse_ast is None or module_name_from_file is None or ImportIndex is None:
        raise RuntimeError("discovery utils unavailable")
    src_path = Path(file_path)
    src_text = src_path.read_text(encoding="utf-8", errors="ignore") if src_path.exists() else ""
    tree = parse_ast(src_text, filename=str(src_path))
    node = _find_best_node_at(tree, line, ch)

    # Attempt template string literal detection first
    s_val: Optional[str] = None
    try:
        s_val = get_constant_str(node) if node is not None else None  # type: ignore[arg-type]
    except Exception:
        s_val = None
    if isinstance(s_val, str) and s_val:
        return {"kind": "template", "key": s_val}

    # Otherwise, try resolving dotted expression (Name / Attribute / Call)
    import ast

    expr: Optional[ast.expr] = None
    if isinstance(node, ast.Call):
        expr = node.func
    elif isinstance(node, (ast.Attribute, ast.Name)):
        expr = node
    # If the node is an arg within a Call, bubble up one level (common in path('r', view))
    if expr is None and isinstance(node, ast.AST):
        parent_call = _nearest_parent_call_containing(tree, node, line, ch)
        if parent_call is not None:
            # Likely inside include/path second arg
            if len(parent_call.args) >= 2:
                expr_candidate = parent_call.args[1]
                if _pos_in_span((line, ch), _node_span(expr_candidate) or ((0, 0), (0, 0))):
                    expr = expr_candidate

    if expr is not None:
        mod_name = module_name_from_file(project_root, file_path)
        import_index = ImportIndex.build(tree, mod_name)
        dotted = import_index.resolve_expr(expr) or dotted_name_from_expr(expr) or ""
        dotted = strip_trailing(dotted, ".as_view") if dotted else dotted
        # Expect form module.qualname or bare name
        if dotted:
            # If bare name, try to qualify by detecting module source
            head_tail = dotted.rsplit(".", 1)
            if len(head_tail) == 1:
                # Try local module candidate (best-effort)
                dotted = f"{mod_name}.{dotted}"
            return {"kind": "view", "key": dotted}

    return {"kind": "unknown", "key": ""}


def _nearest_parent_call_containing(tree, node, line: int, ch: int):
    import ast

    target_span = _node_span(node)
    best = None
    best_span = None
    for n in ast.walk(tree):
        if isinstance(n, ast.Call):
            span = _node_span(n)
            if span and _pos_in_span((line, ch), span):
                if best_span is None or _span_smaller(span, best_span):
                    best = n
                    best_span = span
    return best


def handle_request(req: Dict[str, Any]) -> Dict[str, Any]:
    method = req.get("method")
    params = req.get("params") or {}
    id_ = req.get("id")

    try:
        if method == "ping":
            return json_reply({"ok": True}, id_=id_)

        if method == "getCommands":
            cwd = params.get("cwd")
            if not cwd:
                raise ValueError("Missing 'cwd' in params")
            if not Path(cwd).exists():
                raise ValueError(f"cwd does not exist: {cwd}")
            commands = run_manage_help_commands(cwd)
            return json_reply({"commands": commands}, id_=id_)

        if method == "getCommandOptions":
            cwd = params.get("cwd")
            command = params.get("command")
            if not cwd or not command:
                raise ValueError("Missing 'cwd' or 'command' in params")
            if not Path(cwd).exists():
                raise ValueError(f"cwd does not exist: {cwd}")
            options = run_manage_help_for_command(cwd, command)
            return json_reply({"options": options}, id_=id_)

        # ----------------------
        # Indexing / Navigation RPCs
        # ----------------------
        if method == "indexProject":
            cwd = params.get("cwd")
            template_roots = params.get("templateRoots")
            max_depth = int(params.get("maxIncludeDepth", 8))
            if not cwd:
                raise ValueError("Missing 'cwd' in params")
            data = _index_project(cwd, template_roots=template_roots, max_include_depth=max_depth)
            return json_reply({"index": data}, id_=id_)

        if method == "definitionAt":
            cwd = params.get("cwd")
            file = params.get("file")
            line = params.get("line")  # 1-based
            ch = params.get("character")  # 0-based
            if not cwd or not file or line is None or ch is None:
                raise ValueError("Missing 'cwd', 'file', 'line', or 'character'")
            idx = _get_or_index(cwd)
            sym = _resolve_symbol_at(cwd, file, int(line), int(ch))
            defs: List[Dict[str, Any]] = []
            if sym["kind"] == "view":
                vkey = sym["key"]
                v = idx.get("views", {}).get(vkey)
                if v:
                    defs.append(
                        {
                            "kind": "view",
                            "uri": v.get("filepath"),
                            "range": {
                                "start": {"line": int(v.get("lineno", 1)), "character": 0},
                                "end": {"line": int(v.get("lineno", 1)) + 1, "character": 0},
                            },
                            "target": vkey,
                        }
                    )
            elif sym["kind"] == "template":
                tkey = sym["key"]
                t = idx.get("templates", {}).get(tkey)
                if t:
                    for f in t.get("files", []) or []:
                        defs.append(
                            {
                                "kind": "template",
                                "uri": f,
                                "range": {
                                    "start": {"line": 1, "character": 0},
                                    "end": {"line": 1, "character": 0},
                                },
                                "target": tkey,
                            }
                        )
            return json_reply({"definitions": defs}, id_=id_)

        if method == "referencesFor":
            cwd = params.get("cwd")
            symbol = params.get("symbol")  # optional fully-qualified view or template name
            file = params.get("file")
            line = params.get("line")
            ch = params.get("character")
            if not cwd:
                raise ValueError("Missing 'cwd'")
            idx = _get_or_index(cwd)
            sym: Dict[str, Any]
            if symbol:
                # Heuristically classify symbol
                if symbol in (idx.get("views", {}) or {}):
                    sym = {"kind": "view", "key": symbol}
                elif symbol in (idx.get("templates", {}) or {}):
                    sym = {"kind": "template", "key": symbol}
                else:
                    sym = {"kind": "unknown", "key": symbol}
            else:
                if not file or line is None or ch is None:
                    raise ValueError("Provide either 'symbol' or ('file','line','character')")
                sym = _resolve_symbol_at(cwd, file, int(line), int(ch))

            refs: List[Dict[str, Any]] = []
            if sym["kind"] == "view":
                vkey = sym["key"]
                # URLs that reference this view
                for up in idx.get("url_patterns", []) or []:
                    if up.get("view_resolved") == vkey:
                        refs.append(
                            {
                                "kind": "url",
                                "uri": up.get("filepath"),
                                "range": {
                                    "start": {"line": int(up.get("lineno", 1)), "character": 0},
                                    "end": {"line": int(up.get("lineno", 1)) + 1, "character": 0},
                                },
                                "context": {
                                    "route": up.get("route"),
                                    "name": up.get("name"),
                                },
                            }
                        )
                # Views-to-templates edges (secondary info)
                v = idx.get("views", {}).get(vkey)
                if v:
                    for t in v.get("templates", []) or []:
                        tmap = idx.get("templates", {}).get(t)
                        if tmap:
                            for f in tmap.get("files", []) or []:
                                refs.append(
                                    {
                                        "kind": "template",
                                        "uri": f,
                                        "range": {
                                            "start": {"line": 1, "character": 0},
                                            "end": {"line": 1, "character": 0},
                                        },
                                        "context": {"template": t},
                                    }
                                )
            elif sym["kind"] == "template":
                tkey = sym["key"]
                # Views that render this template
                for vkey, v in (idx.get("views", {}) or {}).items():
                    if tkey in (v.get("templates", []) or []):
                        refs.append(
                            {
                                "kind": "view",
                                "uri": v.get("filepath"),
                                "range": {
                                    "start": {"line": int(v.get("lineno", 1)), "character": 0},
                                    "end": {"line": int(v.get("lineno", 1)) + 1, "character": 0},
                                },
                                "context": {"view": vkey},
                            }
                        )
                # URLs via view links
                for up in idx.get("url_patterns", []) or []:
                    vkey = up.get("view_resolved")
                    v = idx.get("views", {}).get(vkey or "")
                    if v and tkey in (v.get("templates", []) or []):
                        refs.append(
                            {
                                "kind": "url",
                                "uri": up.get("filepath"),
                                "range": {
                                    "start": {"line": int(up.get("lineno", 1)), "character": 0},
                                    "end": {"line": int(up.get("lineno", 1)) + 1, "character": 0},
                                },
                                "context": {"route": up.get("route"), "name": up.get("name")},
                            }
                        )
            return json_reply({"references": refs}, id_=id_)

        if method == "codeLensFor":
            cwd = params.get("cwd")
            file = params.get("file")
            if not cwd or not file:
                raise ValueError("Missing 'cwd' or 'file'")
            idx = _get_or_index(cwd)
            lenses: List[Dict[str, Any]] = []
            # For URL modules: show lens per url entry
            for up in idx.get("url_patterns", []) or []:
                if up.get("filepath") == file:
                    vkey = up.get("view_resolved")
                    title = ""
                    if vkey:
                        v = idx.get("views", {}).get(vkey)
                        t_count = len(v.get("templates", []) or []) if v else 0
                        title = f"View: {vkey} • Templates: {t_count}"
                    else:
                        title = "Unresolved view"
                    lenses.append(
                        {
                            "range": {
                                "start": {"line": int(up.get("lineno", 1)), "character": 0},
                                "end": {"line": int(up.get("lineno", 1)) + 1, "character": 0},
                            },
                            "command": {"title": title},
                        }
                    )
            # For view modules: show lens per view def
            mod_name = module_name_from_file(cwd, file) if module_name_from_file else None
            for vkey, v in (idx.get("views", {}) or {}).items():
                if v.get("filepath") == file:
                    # Count url references
                    url_count = 0
                    for up in idx.get("url_patterns", []) or []:
                        if up.get("view_resolved") == vkey:
                            url_count += 1
                    t_list = v.get("templates", []) or []
                    title = f"URLs: {url_count} • Templates: {len(t_list)}"
                    lenses.append(
                        {
                            "range": {
                                "start": {"line": int(v.get("lineno", 1)), "character": 0},
                                "end": {"line": int(v.get("lineno", 1)) + 1, "character": 0},
                            },
                            "command": {"title": title},
                        }
                    )
            return json_reply({"codeLenses": lenses}, id_=id_)

        if method == "documentLinksFor":
            cwd = params.get("cwd")
            file = params.get("file")
            if not cwd or not file:
                raise ValueError("Missing 'cwd' or 'file'")
            idx = _get_or_index(cwd)
            # Parse file and collect string literals and view expressions
            p = Path(file)
            text = p.read_text(encoding="utf-8", errors="ignore") if p.exists() else ""
            tree = parse_ast(text, filename=str(p)) if parse_ast else None
            links: List[Dict[str, Any]] = []
            if tree is not None:
                import ast

                mod_name = module_name_from_file(cwd, file) if module_name_from_file else ""
                import_index = ImportIndex.build(tree, mod_name) if ImportIndex else None
                for n in _walk_with_positions(tree):
                    # Template string literals
                    if isinstance(n, ast.Constant):
                        sval = n.value if isinstance(n.value, str) else None
                        if isinstance(sval, str) and sval in (idx.get("templates", {}) or {}):
                            tmap = idx.get("templates", {}).get(sval)
                            if tmap:
                                for f in tmap.get("files", []) or []:
                                    span = _node_span(n) or (
                                        (getattr(n, "lineno", 1), getattr(n, "col_offset", 0)),
                                        (getattr(n, "lineno", 1), getattr(n, "col_offset", 0) + max(len(sval), 1)),
                                    )
                                    links.append(
                                        {
                                            "range": {
                                                "start": {"line": int(span[0][0]), "character": int(span[0][1])},
                                                "end": {"line": int(span[1][0]), "character": int(span[1][1])},
                                            },
                                            "target": f,
                                            "tooltip": f"Template: {sval}",
                                        }
                                    )
                    # View expressions in urls files become links to view definitions
                    if isinstance(n, ast.Call):
                        # path(..., view)
                        if len(n.args) >= 2:
                            expr = n.args[1]
                            dotted = import_index.resolve_expr(expr) if import_index else None
                            if not dotted:
                                dotted = dotted_name_from_expr(expr) if dotted_name_from_expr else None
                            if dotted:
                                dotted = strip_trailing(dotted, ".as_view") if strip_trailing else dotted
                                # Try to resolve to a view in index
                                # If dotted is bare, attempt to find module file
                                mk = dotted.rsplit(".", 1)
                                if len(mk) == 1 and module_name_from_file:
                                    dotted = f"{module_name_from_file(cwd, file)}.{dotted}"
                                v = (idx.get("views", {}) or {}).get(dotted)
                                if v:
                                    span = _node_span(expr)
                                    if span:
                                        links.append(
                                            {
                                                "range": {
                                                    "start": {"line": int(span[0][0]), "character": int(span[0][1])},
                                                    "end": {"line": int(span[1][0]), "character": int(span[1][1])},
                                                },
                                                "target": v.get("filepath"),
                                                "tooltip": f"View: {dotted}",
                                            }
                                        )
            return json_reply({"links": links}, id_=id_)

        # Unknown method
        return json_reply(None, {"code": -32601, "message": f"Method not found: {method}"}, id_=id_)
    except Exception as e:
        return json_reply(None, {"code": -32000, "message": str(e)}, id_=id_)


def main() -> None:
    # Read line-delimited JSON from stdin and write line-delimited JSON to stdout
    # Make stdout unbuffered
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
    
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as e:
            sys.stdout.write(json_reply(None, {"code": -32700, "message": f"Parse error: {e}"}, id_=None) + "\n")
            sys.stdout.flush()
            continue

        resp = handle_request(req)
        sys.stdout.write(resp + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
