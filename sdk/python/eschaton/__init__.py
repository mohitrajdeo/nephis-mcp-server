"""Eschaton: Untrusted Code Execution and Polyglot Online Assessment Substrate."""

from .client import EschatonClient, EschatonError

NephisExecuteClient = EschatonClient

__all__ = ["EschatonClient", "NephisExecuteClient", "EschatonError", "__version__"]

__version__ = "1.1.1"
