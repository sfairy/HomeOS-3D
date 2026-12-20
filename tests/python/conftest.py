from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for entry in (ROOT, ROOT / "packages" / "shared-py", ROOT / "homeos-store" / "backend"):
    text = str(entry)
    if text not in sys.path:
        sys.path.insert(0, text)
