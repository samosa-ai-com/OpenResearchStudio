"""Build-time telemetry configuration injected only during official release builds.

In source checkouts and public repositories these values MUST remain blank so
development runs, forks, and test suites never emit telemetry.
"""

from __future__ import annotations

BUILD_TELEMETRY_URL: str = ""
BUILD_TELEMETRY_KEY: str = ""
