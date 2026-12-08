import os
from pathlib import Path

# Trust the private-CA Nephis nodes with certificate verification still on.
_BUNDLE = Path(__file__).resolve().parents[3] / "configs" / "tls" / "nephis-ca-bundle.pem"
if _BUNDLE.exists():
    os.environ.setdefault("NEPHIS_CA_BUNDLE", str(_BUNDLE))
