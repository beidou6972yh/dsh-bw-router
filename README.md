# WB Router — see the plan before your agent spends

**A model router for DeepSeek Harness and OpenAI-compatible endpoints.**  
See the plan before your agent spends. · 先看计划，你点头才执行。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Release](https://img.shields.io/badge/release-1.0.3.18-informational)
![DSH plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-6f42c1)

**English** | [简体中文](README.zh-CN.md)

> Not an official DeepSeek plugin. This is an independent community project.

## What it is

WB Router splits a task into a short staged plan, proposes a model for each stage, and shows the
estimated cost when a price is known. Nothing is sent to a model until you approve the plan.
After each stage it records what was actually used.

- **Plan first, spend later** — the plan card shows each stage, the model and the reason; a stage
  is executed only after you confirm it.
- **Per-stage model choice, in-session switching** — switch the model for one stage or the next
  stage without losing the conversation context.
- **Self-hosted and OpenAI-compatible** — point it at your own endpoints or a local server; when a
  price is unknown it says so instead of guessing.

## Quick start (Pro plugin, 1 command)

Requires DeepSeek Harness `^0.2.1-rc.2` and Node.js `>=20`.

```sh
dsh plugin --profile web add 'https://github.com/beidou6972yh/dsh-bw-router/releases/download/v1.0.3.18/dsh-wb-pro-0.2.8.tgz'
```

Then restart the running `dsh web` host once. The package declares `dsh.bundle`, so it is enabled
after restart.

> npm publication is pending; until then use the Release tarball above.

### Also available

- **Max plugin (planning through the self-hosted gateway):**
  `dsh plugin --profile web add 'https://github.com/beidou6972yh/dsh-bw-router/releases/download/v1.0.3.18/dsh-wb-max-0.2.8.tgz'`
- **Gateway only (Python 3.10+, verified on 3.12):** unpack `gateway-1.0.3.18.tar.gz`, edit
  `gateway/upstreams.json` (the gateway reads the file at the gateway root — **not**
  the legacy `config/upstreams.json`), install `PyYAML` and `requests`, then `python3 gateway/main.py`
  (defaults to `127.0.0.1:18790`). See [gateway/INSTALL.md](gateway/INSTALL.md).
- **Skill / MCP:** `skill-mcp/` contains the `wb-max-router` skill and the `wb-max-mcp` server.
- **Root plugin:** the repository root package (`dsh-bw-router`) is the combined plugin for DSH.

## Who it's for / not for

**For:** people running DeepSeek Harness who want to choose a model per stage, inspect a plan and
estimated cost before a run, and switch models without starting a new conversation.

**Not for:** people who want fully automatic routing with no confirmation step; people looking for
a hosted SaaS or a managed API proxy; setups that need exact tokenizer-accurate billing before a
run (prices are estimates and must be configured).

## How it works

1. **Plan** — describe the task; the plugin proposes stages, a model per stage and the reason.
2. **Approve** — nothing runs until you confirm the plan on the plan card.
3. **Run** — each stage runs on its assigned model; you can change a stage's model before it runs.
4. **Reconcile** — the plugin records usage per stage and shows estimated vs. recorded cost when
   the host provides prices.

## Process comparison

Process differences, not performance claims — verified from public READMEs on 2026-12-18.
Features vary by version.

| | Manual model switching | Rule-based router plugin | Forwarding gateway | WB Pro (DSH) | WB Max (DSH + gateway) |
|---|---|---|---|---|---|
| Staged plan | By hand | None / per step | No | Yes | Yes |
| Model + reason per stage | By hand | Rules | No | Yes (cost when host has prices) | Yes (gateway pricebook + estimate) |
| Approve before execution | You click | Automatic | Automatic | Yes (plan card) | Yes (plan card) |
| Switch model in the same session | Client-dependent | Per step | No | Yes | Yes |
| Cost reconciliation | By hand | Partial | Summary | Per-stage usage; says so if host is unpriced | Estimate vs. recorded |
| Needs a gateway | No | No | Yes | No | Yes |
| Self-hosted / local models | Client-dependent | Implementation-dependent | Yes | Yes | Yes |
| License | — | Varies | Varies | MIT | MIT |

## Known limitations

- **Platforms:** Linux and containers are verified. Windows needs `pip install tzdata` on first
  run. macOS is not verified.
- **Prices:** estimates only. An unknown price is reported as unknown, not as zero. Configure
  `gateway/config/pricebook.json` and `gateway/config/fx-rates.json` for the gateway.
- **Plugin HTTP routes** require the DSH connection trust check; unauthenticated requests are
  rejected with 401/403.
- **No default tokenizer / subscription quota passthrough.** Context-governance enforcement is
  still in shadow mode.
- **Screenshots/demo GIF:** not yet included in this README.

## Docs

- [Quick start (Chinese)](docs-open/WB-Router-Quick-Start.md)
- [User guide (Chinese)](docs-open/WB-Router-User-Guide.v1.0.0.md)
- [Gateway install](gateway/INSTALL.md)
- [Agent install guide](docs-open/WB-Router-Agent-Install.md)
- [Changelog](CHANGELOG.md)

## Security and privacy

API keys are read from environment variables (`WB_GATEWAY_API_KEY`, or a file referenced by
`WB_GATEWAY_KEY_FILE` with mode 600). They are not written into the repository or logs. The
gateway listens on `127.0.0.1` by default. Issues and design questions are welcome in the issue
tracker.

## License

MIT
