"""Resolve gateway rules once when building a configuration snapshot."""
from dataclasses import dataclass
from fnmatch import fnmatchcase
from pathlib import Path
from typing import Literal

from apicompat import ModelCapabilities
from pydantic import BaseModel, TypeAdapter

RULES_PATH = Path(__file__).resolve().parents[2] / "compatibility.json"


@dataclass(frozen=True)
class Capabilities(ModelCapabilities):
    fill_native_budget: bool = False
    flatten_tools: bool = False
    structured_output: Literal["native", "prompt"] = "native"


class Match(BaseModel):
    model: str | list[str] = "*"
    base_url: str | list[str] = "*"

    def applies_to(self, model: str, base_url: str) -> bool:
        return matches(base_url, self.base_url) and (
            matches(model, self.model) or matches(model.replace(".", "-"), self.model)
        )


def matches(value: str, patterns: str | list[str]) -> bool:
    if isinstance(patterns, str):
        patterns = [patterns]
    return any(fnmatchcase(value, pattern) for pattern in patterns)


class Rule(BaseModel):
    match: Match
    capabilities: dict


class RuleBook(BaseModel):
    profiles: dict[str, dict] = {}
    rules: list[Rule] = []

    def resolve(self, model: str, base_url: str, profile: str | None) -> Capabilities:
        values = {}
        model = model.lower()
        for rule in self.rules:
            if rule.match.applies_to(model, base_url):
                values.update(rule.capabilities)
        if profile is not None:
            if not isinstance(profile, str) or profile not in self.profiles:
                raise ValueError(f"unknown compatibility: {profile}")
            values.update(self.profiles[profile])
        return Capabilities(**values)


CAPABILITY_ADAPTER = TypeAdapter(Capabilities)


def load_rules() -> RuleBook:
    book = RuleBook.model_validate_json(RULES_PATH.read_bytes(), extra="forbid")
    # Validate each partial override once, without filling in unspecified keys.
    patches = list(book.profiles.values()) + [rule.capabilities for rule in book.rules]
    for patch in patches:
        parsed = CAPABILITY_ADAPTER.validate_python(patch, extra="forbid")
        patch.update({key: getattr(parsed, key) for key in patch})
    return book
