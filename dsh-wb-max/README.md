# dsh-wb-max（WB-GearPilot Max）

DSH Max 插件：在 DSH 界面里调用 WB驭档·模型智能换挡系统网关（`/v1/route/plan`）——计划卡、确认开工、会话内按段切模型；网关未运行时明示不可用。

- 宿主：DeepSeek Harness `^0.2.1-rc.2`（web 客户端）
- 依赖：运行中的 WB-GearPilot网关（默认 `127.0.0.1:18790`；在网关 `/v1/route/plan` 可用时生效）
- 安装：`dsh plugin --profile <profile> add <本包 tgz>`，重启 `dsh web`
- 许可：MIT

## 可选配置

- 直连桥（网关不代理、只有原生一种写法的上游）：在浏览器 `localStorage` 的 `wb.directBridge.providers` 里用逗号分隔声明。**未设置＝不启用该捷径**，统一走「网关优先、失败退原生」；设置后这些 provider 只给原生候选。
- 原生回落白名单由「网关已注册模型」动态推导，不含任何写死的上游键；如某上游不经网关、需要额外的原生兜底，在 `wb.nativeFallback.providers` 里用逗号分隔补声明。

> 本仓库内的 `dist/client/client.js` 为隐私清理副本：余额快照 `SNAP` 已清空（`items:[]`），不含真实金额。
