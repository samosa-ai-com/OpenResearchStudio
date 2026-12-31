"""Admin Control Plane REST/SSE API package (`docs/API_SPEC.md`)."""

from __future__ import annotations

from fastapi import APIRouter, Depends

from openresearchstudio.api.deps import require_admin_auth
from openresearchstudio.api.routers import (
    audit,
    auth,
    backup,
    clients,
    events,
    importers,
    rules,
    secrets,
    servers,
    settings,
    snippets,
    studio_projects,
    studio_research,
    tester,
    tools,
)


def create_api_v1_router() -> APIRouter:
    """Build the `/api/v1` router mounting all core admin CRUD routers."""
    router = APIRouter()
    router.include_router(auth.router)
    router.include_router(settings.router)
    router.include_router(tester.router)
    router.include_router(servers.router)
    router.include_router(snippets.router)
    router.include_router(clients.router)
    router.include_router(rules.router)
    router.include_router(secrets.router)
    router.include_router(importers.router)
    router.include_router(backup.router)
    router.include_router(tools.router)
    router.include_router(audit.router)
    router.include_router(events.router)
    router.include_router(studio_projects.router, dependencies=[Depends(require_admin_auth)])
    router.include_router(studio_research.router, dependencies=[Depends(require_admin_auth)])
    return router


__all__ = ["create_api_v1_router"]
