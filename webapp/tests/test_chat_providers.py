"""Chat providers (app/chat_providers.py) with fake keys: off / anthropic / bedrock, keys per request, server-key fallback
only when allowed, inherited credentials of the server blanked for the CLI child, model ids per provider, no key material
in status() or repr(). No network call; the Anthropic path is checked here only (it is not run live)."""
import pytest

from app import chat_providers as cp

FAKE_ANTHROPIC = "sk-ant-" + "test" + "A" * 30          # split so the secret scan does not flag the test itself
FAKE_BEDROCK = "B" * 40
SERVER_ENV = dict(ANTHROPIC_API_KEY="srv" + "-anthropic-" + "x" * 20, AWS_BEARER_TOKEN_BEDROCK="srv" + "-bedrock-" + "y" * 20,
                  AWS_REGION="us-east-1", CLAUDE_CODE_USE_BEDROCK="1", AWS_PROFILE="someone")


@pytest.fixture
def env(monkeypatch):
    for k in ("DISATLAS_CHAT", "DISATLAS_CHAT_ALLOW_SERVER_KEY", "DISATLAS_CHAT_MODEL", "DISATLAS_DEEP_MODEL",
              "ANTHROPIC_BEDROCK_BASE_URL", "CLAUDE_CODE_SKIP_BEDROCK_AUTH", "AWS_DEFAULT_REGION", "AWS_ACCESS_KEY_ID",
              "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN") + tuple(SERVER_ENV):
        monkeypatch.delenv(k, raising=False)
    return monkeypatch


def test_off_by_default(env):
    assert cp.provider() == "off"
    with pytest.raises(cp.ChatOff):
        cp.from_request({})
    env.setenv("DISATLAS_CHAT", "nonsense")
    assert cp.provider() == "off"


def test_anthropic_user_key_and_blanking(env):
    env.setenv("DISATLAS_CHAT", "anthropic")
    for k, v in SERVER_ENV.items():
        env.setenv(k, v)
    with pytest.raises(cp.MissingKey):                     # server key present but fallback not allowed
        cp.from_request({})
    with pytest.raises(cp.MissingKey):
        cp.from_request({cp.HEADER_ANTHROPIC_KEY: "short"})
    c = cp.from_request({cp.HEADER_ANTHROPIC_KEY: FAKE_ANTHROPIC})
    assert c.source == "user" and FAKE_ANTHROPIC not in repr(c) and FAKE_ANTHROPIC not in str(c)
    e = cp.sdk_env(c)
    assert e["ANTHROPIC_API_KEY"] == FAKE_ANTHROPIC
    for k in ("CLAUDE_CODE_USE_BEDROCK", "AWS_BEARER_TOKEN_BEDROCK", "AWS_PROFILE", "AWS_REGION"):
        assert e[k] == "", k                                # the server's Bedrock settings never reach an Anthropic turn
    assert c.secrets() == [FAKE_ANTHROPIC]
    assert cp.models() == ("claude-sonnet-5-5", "claude-opus-5-5")


def test_anthropic_server_key_only_when_allowed(env):
    env.setenv("DISATLAS_CHAT", "anthropic")
    env.setenv("ANTHROPIC_API_KEY", SERVER_ENV["ANTHROPIC_API_KEY"])
    env.setenv("DISATLAS_CHAT_ALLOW_SERVER_KEY", "1")
    c = cp.from_request({})
    assert c.source == "server" and cp.sdk_env(c)["ANTHROPIC_API_KEY"] == SERVER_ENV["ANTHROPIC_API_KEY"]


def test_bedrock_user_token(env):
    env.setenv("DISATLAS_CHAT", "bedrock")
    env.setenv("ANTHROPIC_API_KEY", SERVER_ENV["ANTHROPIC_API_KEY"])
    env.setenv("ANTHROPIC_BEDROCK_BASE_URL", "https://gateway.example.org/bedrock")
    with pytest.raises(cp.MissingKey):
        cp.from_request({cp.HEADER_AWS_TOKEN: FAKE_BEDROCK})                     # no region anywhere
    with pytest.raises(cp.MissingKey):
        cp.from_request({cp.HEADER_AWS_TOKEN: FAKE_BEDROCK, cp.HEADER_AWS_REGION: "mars"})
    c = cp.from_request({cp.HEADER_AWS_TOKEN: FAKE_BEDROCK, cp.HEADER_AWS_REGION: "eu-west-1"})
    e = cp.sdk_env(c)
    assert e["CLAUDE_CODE_USE_BEDROCK"] == "1" and e["AWS_BEARER_TOKEN_BEDROCK"] == FAKE_BEDROCK and e["AWS_REGION"] == "eu-west-1"
    assert e["ANTHROPIC_API_KEY"] == ""                                          # the server's Anthropic key is blanked
    assert e["ANTHROPIC_BEDROCK_BASE_URL"] == "https://gateway.example.org/bedrock"   # operator's gateway passes through
    assert cp.models() == ("us.anthropic.claude-sonnet-5-5", "us.anthropic.claude-opus-5-5")


def test_model_id_forms(env):
    assert cp.to_provider_id("us.anthropic.claude-sonnet-5-5", "anthropic") == "claude-sonnet-5-5"
    assert cp.to_provider_id("claude-sonnet-5-5", "bedrock") == "us.anthropic.claude-sonnet-5-5"
    assert cp.to_provider_id("eu.anthropic.claude-sonnet-5-5", "bedrock") == "eu.anthropic.claude-sonnet-5-5"
    env.setenv("DISATLAS_CHAT", "anthropic"); env.setenv("DISATLAS_CHAT_MODEL", "us.anthropic.claude-haiku-5-5")
    assert cp.models()[0] == "claude-haiku-5-5"


def test_status_has_no_key_material(env):
    for prov in ("off", "anthropic", "bedrock"):
        env.setenv("DISATLAS_CHAT", prov)
        for k, v in SERVER_ENV.items():
            env.setenv(k, v)
        s = repr(cp.status())
        assert not any(v in s for v in SERVER_ENV.values() if len(v) > 12), prov
