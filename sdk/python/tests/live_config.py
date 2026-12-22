import os
import ssl
import unittest

_BUNDLE_PATH = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "..", "..", "configs", "tls", "nephis-ca-bundle.pem")
)
if os.path.isfile(_BUNDLE_PATH):
    os.environ.setdefault("NEPHIS_CA_BUNDLE", _BUNDLE_PATH)


def _build_ssl_context() -> ssl.SSLContext:
    """Verified TLS by default. Private-CA nodes are trusted via NEPHIS_CA_BUNDLE."""
    ca_bundle = os.environ.get("NEPHIS_CA_BUNDLE")
    if ca_bundle:
        return ssl.create_default_context(cafile=ca_bundle)
    if os.environ.get("NEPHIS_TLS_INSECURE", "").lower() in ("1", "true", "yes"):
        return ssl._create_unverified_context()
    return ssl.create_default_context()


_DEFAULT_SSL_CTX = _build_ssl_context()

THANATON_URL = os.environ.get("THANATON_API_URL", "https://nephis.theeducode.com")
NEPHIS_URL = os.environ.get("NEPHIS_API_URL", "https://nephis.theeducode.com")
MNEMON_URL = os.environ.get("MNEMON_API_URL", "https://db.theeducode.com")
ANCHOR_PROJECT_ID = os.environ.get("NEPHIS_ANCHOR_PROJECT", "3eb8d9e9-819f-47b1-89b3-5157b88570a8")

_cached_key = None


def get_live_api_key() -> str:
    """Return live API key from environment or cleanly SkipTest offline."""
    global _cached_key
    if _cached_key:
        return _cached_key
    env_key = os.environ.get("NEPHIS_API_KEY") or os.environ.get("THANATON_API_KEY")
    if env_key:
        _cached_key = env_key
        return _cached_key
    raise unittest.SkipTest("NEPHIS_API_KEY is unset; skipping live-cloud test in offline environment")
