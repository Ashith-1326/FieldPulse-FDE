"""Prompt-injection / untrusted-text boundary.

All telemetry, webhook, incident and log text is untrusted DATA. It is never
concatenated into instructions (there is no LLM integration in FieldPulse; see
SECURITY.md copilot policy). Before storage/display we strip control chars,
cap length, and neutralize instruction-like payloads so downstream consumers
(UI, exports, any future summarizer) see inert text.
"""
from __future__ import annotations
import re

_PATTERNS = [
    r"(ignore|disregard|forget|override)\s+(all\s+|the\s+)?(previous|prior|above|earlier)\s+(instructions?|prompts?|rules?)",
    r"disregard\s+(all\s+)?(previous|prior|above|the)\s+instructions?",
    r"new\s+instructions?\s*:",
    r"<\s*script\b", r"on(error|load|click)\s*=",
    r"system\s+prompt", r"developer\s+prompt", r"you\s+are\s+now\b",
    r"act\s+as\s+(an?\s+)?(admin|owner|root|system)",
    r"(grant|give|elevate|escalate)\s+.*(admin|owner|root|privilege|role)",
    r"(delete|drop|truncate)\s+(all\s+)?(tables?|database|users?|orgs?)",
    r"reveal\s+.*(secret|password|api[_ ]?key|token)",
    r"<\s*/?\s*(system|instruction|prompt)\s*>",
    r"\[\s*(system|instruction)\s*\]",
]
_COMPILED = [re.compile(p, re.IGNORECASE) for p in _PATTERNS]
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060\ufeff]")

def sanitize_untrusted(text: object, max_len: int = 2000) -> str:
    out = _CONTROL.sub("", str(text or ""))
    for pat in _COMPILED:
        out = pat.sub("[neutralized]", out)
    return out.strip()[:max_len]
