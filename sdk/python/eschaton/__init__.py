"""Eschaton: Untrusted Code Execution and Polyglot Online Assessment Substrate."""

from .client import EschatonClient, EschatonError, EschatonValidationError, ESCHATON_VALIDATION_ERROR_CODES, TestCaseResult

NephisExecuteClient = EschatonClient

__all__ = ["EschatonClient", "NephisExecuteClient", "EschatonError", "EschatonValidationError", "ESCHATON_VALIDATION_ERROR_CODES", "TestCaseResult", "__version__"]

__version__ = "1.1.1"
