"""Thanaton: copy-deployment sandboxes and execution fabric for AI coding agents (design-partner preview)."""

from .client import AgentEnvManager, Client, SandboxManager, ThanatonClient

Thanaton = Client
from .config import detect_project_runtime, generate_nephis_toml, parse_nephis_toml
from .exceptions import (
    APIError,
    EgressPolicyViolationError,
    EschatonFuelExhaustedError,
    EscalationRequiredException,
    ExecutionTimeoutError,
    SSRFSecurityViolationError,
    SandboxNotFoundError,
    SQLError,
    ThanatonCapacityError,
    ThanatonConnectionError,
    ThanatonError,
    ThanatonRateLimitError,
    ThanatonTimeoutError,
)
from .sandbox import ExecResult, Sandbox

__version__ = "1.1.1"
__all__ = [
    "Client",
    "ThanatonClient",
    "Thanaton",
    "Sandbox",
    "SandboxManager",
    "AgentEnvManager",
    "ExecResult",
    "parse_nephis_toml",
    "detect_project_runtime",
    "generate_nephis_toml",
    "ThanatonError",
    "APIError",
    "SandboxNotFoundError",
    "SQLError",
    "ExecutionTimeoutError",
    "ThanatonTimeoutError",
    "ThanatonRateLimitError",
    "ThanatonCapacityError",
    "EschatonFuelExhaustedError",
    "ThanatonConnectionError",
    "EscalationRequiredException",
    "SSRFSecurityViolationError",
    "EgressPolicyViolationError",
]
