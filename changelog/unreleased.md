# 待发布

## 改进

- 写作工作区全部样式表对齐宿主 `Rhea + Olive` OKLCH 语义色彩令牌，支持浅色与深色模式无缝切换，保留 HBS Diff 审阅语义色、写作编辑器纸面令牌与弹层不透明底色。
- 写作笔记目录能力接入通用的 `note.catalog-sources@1` 扩展点（提供 `query`、`prepare`、`open`、`subscribe`），并统一目录条目的打开目标为 `workspace` 契约，解耦笔记管理对写作插件的直接依赖。
- 清单补充静态视图声明 `contributes.views` 与 `activationEvents`，支持宿主按需懒激活写作工作区与跨插件能力。
- 构建阶段通过 SDK 将 122 条 SQL 语句打包为单一 `data/statements.bundle.json`，插件包文件总数从 207 个降至 31 个。

## 修复

- 修复 `query_runtime_writing_note_catalog` 在空页或末页返回 `nextCursor: null` 导致笔记管理解码器报 `writing_note_catalog_response_invalid` 的问题，无下一页时改为省略 `nextCursor`。
- 修复 `prepare_runtime_writing_note_catalog` 未接受前端传入的 `scope: "live"` 导致准备请求被拒的问题。
- 修复 `query_runtime_writing_note_catalog` 因硬编码旧版排序键版本号导致升级 ICU4X 后报 `writing_note_catalog_version` 的问题，改为校验宿主提供的非空排序键版本。
