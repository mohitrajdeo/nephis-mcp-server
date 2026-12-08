import os
from pathlib import Path

# Trust the private-CA Nephis nodes with certificate verification still on.
_BUNDLE = Path(__file__).resolve().parents[3] / "configs" / "tls" / "nephis-ca-bundle.pem"
if _BUNDLE.is_file():
    os.environ.setdefault("NEPHIS_CA_BUNDLE", str(_BUNDLE))

# Legacy live-cloud suites target deprecated anchor IDs/routes; opt in explicitly via NEPHIS_RUN_LEGACY_TESTS=1.
if os.environ.get("NEPHIS_RUN_LEGACY_TESTS") != "1":
    collect_ignore = [
        "test_cli_live_cloud.py",
        "test_mnemon_sdk.py",
        "test_sdk.py",
    ]
