"""Static Django project discovery (AST-based).

This package provides utilities to statically analyze a Django codebase
without importing Django. It indexes URL patterns, resolves view
definitions, and maps template usages to files, building a simple
cross-reference graph between URLs, views, and templates.

Entrypoint: see `discover_project` in `indexer.py`.
"""

from .indexer import discover_project

__all__ = ["discover_project"]

