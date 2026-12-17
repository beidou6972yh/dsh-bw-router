# WB Router — 先看计划，你点头才执行

**DeepSeek Harness 与 OpenAI 兼容接口的模型路由插件。**  
See the plan before your agent spends. · 先看计划，你点头才执行。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Release](https://img.shields.io/badge/release-1.0.3.18-informational)
![DSH plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-6f42c1)

[English](README.md) | **简体中文**

> 非 DeepSeek 官方插件。本项目为独立社区项目。

## 它是什么

WB Router 把一件任务拆成简短的阶段计划，为每个阶段推荐模型；宿主配置了价格时展示预估费用。
在你确认之前，不会把请求发给任何模型；每段结束后记录实际用量。

- **先看计划再花钱**：计划卡列出每段的模型与理由，你点确认才执行。
- **按段选模、同会话切模**：可以只换某一段的模型，或推进到下一段时换模型，不丢上下文。
- **自托管 / OpenAI 兼容**：可指向你自己的接口或本地服务；价格未知时明示未知，不猜数。

## 快速开始（Pro 插件，一条命令）

环境：DeepSeek Harness `^0.2.1-rc.2`，Node.js `>=20`。

```sh
dsh plugin --profile web add 'https://github.com/beidou6972yh/dsh-bw-router/releases/download/v1.0.3.18/dsh-wb-pro-0.2.8.tgz'
```

装完后重启一次正在运行的 `dsh web` 宿主。包内声明了 `dsh.bundle`，重启后自动启用。

> npm 发布暂未完成；目前请使用上面的 Release 包。

### 其他入口

- **Max 插件（经自托管网关做规划）**：
  `dsh plugin --profile web add 'https://github.com/beidou6972yh/dsh-bw-router/releases/download/v1.0.3.18/dsh-wb-max-0.2.8.tgz'`
- **仅网关（Python 3.10+，已在 3.12 验证）**：解包 `gateway-1.0.3.18.tar.gz`，编辑
  `gateway/upstreams.json`（运行时读网关根目录，不是 the legacy `config/upstreams.json`），安装
  `PyYAML` 与 `requests` 后运行 `python3 gateway/main.py`（默认 `127.0.0.1:18790`）。详见
  [gateway/INSTALL.md](gateway/INSTALL.md)。
- **Skill / MCP**：`skill-mcp/` 含 `wb-max-router` 技能与 `wb-max-mcp` 服务。
- **根插件**：仓库根包（`dsh-bw-router`）是 DSH 的联合插件。

## 适合谁 / 不适合谁

**适合**：使用 DeepSeek Harness，希望按阶段选模型、执行前查看计划与预估费用、并能在同一会话里切模型不丢上下文的人。

**不适合**：想完全自动、不需要确认的人；想找托管 SaaS 或托管 API 代理的人；要求执行前按精确 tokenizer 计费的人（预估价格需自行配置）。

## 工作流程

1. **计划**：描述任务，插件给出阶段、每段模型与理由。
2. **确认**：未在计划卡上确认前，不执行任何阶段。
3. **执行**：每段用指定模型运行；执行前可改某段的模型。
4. **对账**：按段记录用量；宿主提供价格时展示预估与记录费用。

## 流程对比

只写流程差异，不作性能结论。核对于 2026-12-18，来源为各项目公开 README；不同版本功能可能有差异。

| | 手工切模型 | 规则型路由插件 | 转发网关 | WB Pro（DSH） | WB Max（DSH + 网关） |
|---|---|---|---|---|---|
| 分段计划 | 人手想 | 无 / 每步规则 | 无 | 有 | 有 |
| 每段模型与理由 | 人手想 | 规则 | 无 | 有（宿主有价时含预估） | 有（网关价目 + 估算） |
| 执行前确认 | 人点 | 自动 | 自动 | 有（计划卡） | 有（计划卡） |
| 同会话切模 | 看客户端 | 逐步 | 无 | 有 | 有 |
| 费用对账 | 人查 | 部分 | 汇总 | 每段用量；宿主无价则明示 | 预估 vs 记录 |
| 需要网关 | 否 | 否 | 是 | 否 | 是 |
| 自托管 / 本地模型 | 看客户端 | 看实现 | 是 | 是 | 是 |
| 许可证 | — | 各自 | 各自 | MIT | MIT |

## 已知限制

- **平台**：Linux / 容器已验证；Windows 首次运行需 `pip install tzdata`；macOS 未验证。
- **价格**：仅为估算；价格未知就显示未知，不按 0 计。网关价格在 `gateway/config/pricebook.json` 与 `gateway/config/fx-rates.json` 配置。
- **插件 HTTP 路由**需通过 DSH 连接信任检查，未认证请求返回 401/403。
- 不提供默认 tokenizer 与订阅额度穿透；上下文治理的强制模式仍处于影子观测阶段。
- **截图 / demo GIF**：本 README 暂未包含。

## 文档

- [快速上手](docs-open/WB-Router-Quick-Start.md)
- [用户指南](docs-open/WB-Router-User-Guide.v1.0.0.md)
- [网关安装](gateway/INSTALL.md)
- [Agent 安装说明](docs-open/WB-Router-Agent-Install.md)
- [变更记录](CHANGELOG.md)

## 安全与隐私

API 密钥只从环境变量读取（`WB_GATEWAY_API_KEY`，或由 `WB_GATEWAY_KEY_FILE` 指向的权限 600 文件），不写入仓库、不进日志。网关默认只监听 `127.0.0.1`。问题与设计讨论欢迎提 issue。

## 许可证

MIT
