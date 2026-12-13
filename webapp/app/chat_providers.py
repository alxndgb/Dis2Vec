"""Model provider and credentials for the DisAtlas chat (Claude Agent SDK).

    DISATLAS_CHAT=off | anthropic | bedrock        default off: no chat routes do any work, the SDK is never imported

Credentials come only from the request (bring your own key) or, when the operator allows it
(DISATLAS_CHAT_ALLOW_SERVER_KEY=1), from the server environment. They are never read from files, never logged, never
written to disk and never returned to the browser.

    anthropic  header X-DisAtlas-Anthropic-Key                 -> ANTHROPIC_API_KEY
               server fallback: ANTHROPIC_API_KEY
    bedrock    headers X-DisAtlas-AWS-Bearer-Token, X-DisAtlas-AWS-Region -> AWS_BEARER_TOKEN_BEDROCK, AWS_REGION
               server fallback: AWS_REGION plus one of AWS_BEARER_TOKEN_BEDROCK, AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY
               (+ AWS_SESSION_TOKEN), or AWS_PROFILE
               a custom Bedrock endpoint is operator configuration: ANTHROPIC_BEDROCK_BASE_URL and
               CLAUDE_CODE_SKIP_BEDROCK_AUTH are passed on when set in the server environment

The Agent SDK starts the Claude Code CLI with ``{**os.environ, **options.env}``. ``sdk_env()`` therefore sets every
credential variable it does not want the child to use to "" so that server credentials (or the other provider's) never
reach a user-keyed run, and points CLAUDE_CONFIG_DIR at a private, empty folder under the run directory so the CLI cannot
fall back to a login stored in the server user's home.

Models: DISATLAS_CHAT_MODEL / DISATLAS_DEEP_MODEL override the defaults below. An id given in the other provider's form
is converted (claude-sonnet-5-5 <-> us.anthropic.claude-sonnet-5-5); the Bedrock region prefix is DISATLAS_BEDROCK_MODEL_PREFIX
(default "us.").
"""
from __future__ import annotations

import os
import re

import disatlas_config as cfg

PROVIDERS = ("off", "anthropic", "bedrock")
DEFAULT_MODELS = {"anthropic": ("claude-sonnet-5-5", "claude-opus-5-5"),
                  "bedrock": ("us.anthropic.claude-sonnet-5-5", "us.anthropic.claude-opus-5-5")}
HEADER_ANTHROPIC_KEY = "X-DisAtlas-Anthropic-Key"
HEADER_AWS_TOKEN = "X-DisAtlas-AWS-Bearer-Token"
HEADER_AWS_REGION = "X-DisAtlas-AWS-Region"

# Every variable through which the CLI could pick up a credential or a provider switch.
CRED_KEYS = ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL",
             "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_SKIP_BEDROCK_AUTH",
             "ANTHROPIC_BEDROCK_BASE_URL", "AWS_BEARER_TOKEN_BEDROCK", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY",
             "AWS_SESSION_TOKEN", "AWS_PROFILE", "AWS_REGION", "AWS_DEFAULT_REGION", "ANTHROPIC_VERTEX_PROJECT_ID")
SECRET_KEYS = ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "AWS_BEARER_TOKEN_BEDROCK",
               "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_ACCESS_KEY_ID")
PASS_KEYS = ("HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy",
             "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "NODE_EXTRA_CA_CERTS")
_KEY_RE = re.compile(r"^[A-Za-z0-9_\-+/=.:]{16,4096}$")
_REGION_RE = re.compile(r"^[a-z]{2}(-[a-z]+)+-\d$")
CLAUDE_CONFIG_DIR = os.path.join(cfg.WEBAPP_CACHE, "claude_config")


class ChatOff(RuntimeError):
    """Chat is switched off on this server (DISATLAS_CHAT=off)."""


class MissingKey(RuntimeError):
    """The request carries no usable key and the server may not use its own."""


def provider() -> str:
    p = (os.environ.get("DISATLAS_CHAT") or "off").strip().lower()
    return p if p in PROVIDERS else "off"


def allow_server_key() -> bool:
    return os.environ.get("DISATLAS_CHAT_ALLOW_SERVER_KEY") == "1"


def to_provider_id(mid: str, prov: str) -> str:
    """Model id in the form the provider expects."""
    mid = str(mid or "").strip()
    bare = re.sub(r"^(?:[a-z]{2,4}\.)?anthropic\.", "", mid)
    if prov == "bedrock":
        if bare.startswith("claude-") and bare == mid:
            return os.environ.get("DISATLAS_BEDROCK_MODEL_PREFIX", "us.") + "anthropic." + bare
        return mid
    return bare


def models(prov: str | None = None) -> tuple[str, str]:
    prov = prov or provider()
    d_main, d_deep = DEFAULT_MODELS.get(prov, DEFAULT_MODELS["anthropic"])
    main = os.environ.get("DISATLAS_CHAT_MODEL") or d_main
    deep = os.environ.get("DISATLAS_DEEP_MODEL") or d_deep
    return to_provider_id(main, prov), to_provider_id(deep, prov)


class Credentials:
    """Credentials for one chat turn. Values stay in memory; repr() and str() never show them."""

    __slots__ = ("provider", "source", "_values")

    def __init__(self, provider_: str, values: dict, source: str):
        self.provider, self.source, self._values = provider_, source, dict(values)

    def env(self) -> dict:
        return dict(self._values)

    def secrets(self) -> list[str]:
        return [v for k, v in self._values.items() if k in SECRET_KEYS and v and len(v) >= 8]

    def __repr__(self) -> str:
        return f"Credentials(provider={self.provider!r}, source={self.source!r}, keys={sorted(self._values)})"

    __str__ = __repr__


def _hdr(headers, name: str) -> str:
    v = headers.get(name) if headers is not None else None
    return (v or "").strip()


def _server_bedrock() -> dict | None:
    e = os.environ
    region = e.get("AWS_REGION") or e.get("AWS_DEFAULT_REGION")
    if not region:
        return None
    if e.get("AWS_BEARER_TOKEN_BEDROCK"):
        return {"AWS_REGION": region, "AWS_BEARER_TOKEN_BEDROCK": e["AWS_BEARER_TOKEN_BEDROCK"]}
    if e.get("AWS_ACCESS_KEY_ID") and e.get("AWS_SECRET_ACCESS_KEY"):
        v = {"AWS_REGION": region, "AWS_ACCESS_KEY_ID": e["AWS_ACCESS_KEY_ID"], "AWS_SECRET_ACCESS_KEY": e["AWS_SECRET_ACCESS_KEY"]}
        if e.get("AWS_SESSION_TOKEN"):
            v["AWS_SESSION_TOKEN"] = e["AWS_SESSION_TOKEN"]
        return v
    if e.get("AWS_PROFILE"):
        return {"AWS_REGION": region, "AWS_PROFILE": e["AWS_PROFILE"]}
    return None


def server_key_available(prov: str | None = None) -> bool:
    prov = prov or provider()
    if prov == "anthropic":
        return bool(os.environ.get("ANTHROPIC_API_KEY"))
    if prov == "bedrock":
        return _server_bedrock() is not None
    return False


def from_request(headers) -> Credentials:
    """Credentials for this turn from the request headers, else (if allowed) the server environment.
    Raises ChatOff or MissingKey; the messages name headers and variables only, never values."""
    prov = provider()
    if prov == "off":
        raise ChatOff("chat is switched off on this server")
    if prov == "anthropic":
        key = _hdr(headers, HEADER_ANTHROPIC_KEY)
        if key:
            if not _KEY_RE.match(key):
                raise MissingKey("the Anthropic API key in the request is not well formed")
            return Credentials(prov, {"ANTHROPIC_API_KEY": key}, "user")
        if allow_server_key() and os.environ.get("ANTHROPIC_API_KEY"):
            return Credentials(prov, {"ANTHROPIC_API_KEY": os.environ["ANTHROPIC_API_KEY"]}, "server")
        raise MissingKey("an Anthropic API key is needed: add yours in the assistant settings")
    token = _hdr(headers, HEADER_AWS_TOKEN)
    if token:
        if not _KEY_RE.match(token):
            raise MissingKey("the Bedrock API key in the request is not well formed")
        region = _hdr(headers, HEADER_AWS_REGION) or os.environ.get("AWS_REGION") or ""
        if not _REGION_RE.match(region):
            raise MissingKey("an AWS region is needed with the Bedrock API key (for example us-east-1)")
        return Credentials(prov, {"AWS_BEARER_TOKEN_BEDROCK": token, "AWS_REGION": region}, "user")
    if allow_server_key():
        v = _server_bedrock()
        if v:
            return Credentials(prov, v, "server")
    raise MissingKey("a Bedrock API key and AWS region are needed: add them in the assistant settings")


def sdk_env(creds: Credentials) -> dict:
    """The env overlay for the CLI child of one turn (see the module docstring)."""
    env = {k: "" for k in CRED_KEYS}
    for k in PASS_KEYS:
        if os.environ.get(k):
            env[k] = os.environ[k]
    env.update(DISABLE_TELEMETRY="1", DISABLE_ERROR_REPORTING="1", DISABLE_AUTOUPDATER="1",
               CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1", CLAUDE_CONFIG_DIR=CLAUDE_CONFIG_DIR)
    if creds.provider == "bedrock":
        env["CLAUDE_CODE_USE_BEDROCK"] = "1"
        for k in ("ANTHROPIC_BEDROCK_BASE_URL", "CLAUDE_CODE_SKIP_BEDROCK_AUTH"):      # operator's custom endpoint
            if os.environ.get(k):
                env[k] = os.environ[k]
    env.update(creds.env())
    return env


def sdk_version() -> str | None:
    try:
        import claude_agent_sdk
        return getattr(claude_agent_sdk, "__version__", "unknown")
    except ImportError:
        return None


def disabled_reason() -> str | None:
    """Why chat cannot run on this server at all (None = it can, given a key)."""
    prov = provider()
    if prov == "off":
        return "chat is switched off on this server (DISATLAS_CHAT=off)"
    if sdk_version() is None:
        return "python package 'claude-agent-sdk' not installed"
    return None


def prepare_config_dir() -> None:
    """Private, empty Claude config folder for the CLI and the session readers of this process."""
    os.makedirs(CLAUDE_CONFIG_DIR, mode=0o700, exist_ok=True)
    os.environ["CLAUDE_CONFIG_DIR"] = CLAUDE_CONFIG_DIR


def status() -> dict:
    """Provider state for /api/chat/status. Never carries key material."""
    prov = provider()
    main, deep = models(prov) if prov != "off" else (None, None)
    srv = server_key_available(prov) and allow_server_key()
    return {"provider": prov, "needs_user_key": prov != "off" and not srv, "server_key": srv,
            "user_key_headers": ({"anthropic": [HEADER_ANTHROPIC_KEY], "bedrock": [HEADER_AWS_TOKEN, HEADER_AWS_REGION]}
                                 .get(prov, [])),
            "model": main, "deep_model": deep}
