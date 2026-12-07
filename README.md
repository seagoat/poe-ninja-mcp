# `poe-ninja-mcp`

PoE1 & PoE2 权威 BD 参考系 MCP 服务（独立仓，`E:\worksrc\poe-ninja-mcp`）。

## 三合一零反爬数据源
1. **`poe.ninja` 公开合法大盘 API**：`index-state` / `build-index-state`（PoE1 & PoE2，6 小时磁盘 TTL 缓存，单飞串行礼貌请求，绝不做 Cloudflare 绕过）。
2. **权威 PoB 标杆库**：支持导入本地多阶段参考 XML（如 `sleepycat.xml`）、`pobb.in` 链接、任意 PoB Base64+zlib 导出码，自动解析全部 `ItemSet` / `SkillSet` / `TreeSpec` / `Spectres` 并标注阶段（`early` / `mid` / `late` / `endgame` / `ag`）与魔血/猎首过滤。
3. **浏览器导出批量导入**：支持接收用户正常浏览器访问 `poe.ninja` 导出的 JSON 批次，自动聚合群体共识热力图。

## 暴露工具（全支持 `content` + `structuredContent`）
- `ninja_status`
- `ninja_meta_overview`
- `benchmark_import`
- `benchmark_list`
- `benchmark_consensus`
- `benchmark_diff`（装备 / 6L 连法与光环 / 天赋树与专精官方简中名 / 灵体 四维精准 Diff）

## 构建与自检（PowerShell）
```powershell
.\scripts\build.ps1
.\scripts\selftest.ps1
```
