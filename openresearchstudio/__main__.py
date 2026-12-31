"""Allow ``python -m openresearchstudio``."""

from openresearchstudio.cli.main import main

if __name__ == "__main__":
    raise SystemExit(main())
