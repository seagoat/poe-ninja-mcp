# 需求管理文档 (01-requirements.md) — `poe-ninja-mcp`

> 依据架构设计 `ClaudeCode/poe/project/poe-ninja-mcp-design.md` 与 `ClaudeCode/poe/project/poe-copilot-architecture.md`（ADR-05）维护。
> 宿主机：`Brian-thinkbook (192.168.12.103)` | 仓库：`E:\worksrc\poe-ninja-mcp`

## 当前进度

- **M1（数据源探针与架构定型）**：✅ 已完成（2026-12-05；实测确认 `poe.ninja` 公开 `index-state` / `build-index-state` 200 OK，内部 builds 详情页受 Cloudflare 保护，拍板三合一零反爬多源方案）
- **M2（独立仓 `poe-ninja-mcp` 核心落地）**：✅ 已完成（2026-12-05；3/3 单测 + `--selftest` 实测 PoE1 `Covens` 124,445 / PoE2 `Forbidden Rites` 124,076 + `sleepycat.xml` 对 `叁翼丝瓜.xml` 实机四维对标通过）
- **M3（接入 `poe-copilot` 侧边栏与四维对比闭环）**：✅ 已完成（2026-12-05；作为第 5 路上游接入 `UpstreamMcpHub`，新增侧边栏「参考系」Tab 与 3 个模型工具 / 4 个 0-token UI 工具）

---

## 功能点与验收清单

### F-001：`poe.ninja` 公开大盘与礼貌缓存层
- **US-001**：作为 PoE1 / PoE2 双修玩家，我希望快速拉取 `poe.ninja` 当前赛季 SC/HC/SSF 的真实升华与主技能流行度大盘，用于横向评估同升华热门路线。
- **AC-001.1**：支持 `poe1` 与 `poe2` 的 `index-state` 与 `build-index-state` 公开 JSON 接口，单飞串行请求 + 本地磁盘 TTL 缓存（默认 6 小时），绝不做 Cloudflare 绕过。
- **AC-001.2**：暴露 `ninja_status` 与 `ninja_meta_overview`，同时返回 `content` + `structuredContent`。

### F-002：多源权威 PoB 标杆库与多阶段拆解
- **US-002**：作为抄作业或对标高手的玩家，我希望导入本地多阶段参考 XML（如 `sleepycat.xml`）、`pobb.in` 链接、PoB 导出码或浏览器导出的榜单 JSON，自动拆出开荒/中配/后期/毕业阶段与装备/技能/天赋树。
- **AC-002.1**：内置零外部依赖 PoB XML / Base64+zlib 解码器，完整解析多套 `ItemSet`、`SkillSet`、`TreeSpec`（含 `nodes` 与 `masteryEffects`）、`Spectres` 与装备文本。
- **AC-002.2**：支持 `benchmark_import` 与 `benchmark_list`，自动识别常见阶段标签（`leveling` / `mid` / `late` / `endgame` / `ag`），并区分排除魔血/猎首的务实中配组。

### F-003：群体共识热力图与四维精准 Diff
- **US-003**：作为正在规划 11D+ 预算升级的玩家，我希望把我的当前 PoB XML 与参考标杆（或群体共识）做逐槽装备、6L 连法/光环、天赋大点/专精（官方简中名）与灵体四维精准 Diff。
- **AC-003.1**：`benchmark_consensus` 支持按升华/主技能/阶段及 `excludeUniques`（如 `Mageblood`）聚合装备、辅石、光环、天赋与灵体占比。
- **AC-003.2**：`benchmark_diff` 输出装备槽位 Diff、主 6L 与辅助/光环 Diff、天赋节点与专精 Diff（复用 `D:\PoeCharm\Data\Translate\zh-rCN\tree_dn.csv` 官方简中名）及灵体 Diff，通过单元测试与 `--selftest` 实机验收。
