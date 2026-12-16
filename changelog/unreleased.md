# 待发布

## 改进

- 写作稿件库、顶部工具栏、左侧工程面板、源码工具栏、SyncTeX 分隔条按钮组、右侧 PDF 编译组合按钮与空态全面统一为宿主 `shadcn/ui`（`Rhea + Olive`）标准组件，顶部工具栏迁移至共享 `WorkspaceHeader`，稿件表格收敛为标准 14px 圆角数据表并消除列间竖线，文件树主文档标记改为透明底图标加悬停提示，导入入口收拢为图标按钮加悬停提示。
- 写作工作区全部下拉菜单（文件、稿件、布局、编译选项、预览视图、文件右键与稿件行操作）及全部弹窗与选择控件（新建、删除确认、重命名、写作设置、插入引用、参考文献管理、导入预检、Git 版本/分支/工作区、执行副本清理与文件操作恢复弹层）统一迁移至宿主标准组件，消除原生下拉框、原生弹窗及禁用项灰底方块。
- 稿件库空态统一对齐宿主 shadcn `Empty` 与居中 `Button` 主操作样式，移除废弃的 `.writing-library-empty` 样式。
- 写作工作区全部样式表对齐宿主 `Rhea + Olive` OKLCH 语义色彩令牌，支持浅色与深色模式无缝切换，保留 HBS Diff 审阅语义色、写作编辑器纸面令牌与弹层不透明底色。
- 写作笔记目录能力接入通用的 `note.catalog-sources@1` 扩展点（提供 `query`、`prepare`、`open`、`subscribe`），并统一目录条目的打开目标为 `workspace` 契约，解耦笔记管理对写作插件的直接依赖。
- 清单补充静态视图声明 `contributes.views` 与 `activationEvents`，支持宿主按需懒激活写作工作区与跨插件能力。
- 构建阶段通过 SDK 将 122 条 SQL 语句打包为单一 `data/statements.bundle.json`，插件包文件总数从 207 个降至 31 个。

## 修复

- 修复浏览器预览模式下缺少 Agent 恢复发现模拟网关导致打开稿件时凭空弹出多条文件操作/撤销记录读取失败提示的问题。
- 修复编辑器差异审阅控制条（`Undo all` / `Keep all`）在较窄编辑列宽度下按钮文字被挤压折成两行的问题。
- 修复本地残留过期 `writing-active` / `writing-visible` 状态时，首次切入写作视图会把已不存在的稿件 ID 重新写回并抢先激活文件会话，导致卡在空编辑器且连续报「无法准备写作文件会话：浏览器预览稿件不存在，请重新创建」等提示的问题；现在仅在目录确认稿件存在后才激活文件运行时，缺失时自动回退至稿件库并清理过期状态。
- 修复 `query_runtime_writing_note_catalog` 在空页或末页返回 `nextCursor: null` 导致笔记管理解码器报 `writing_note_catalog_response_invalid` 的问题，无下一页时改为省略 `nextCursor`。
- 修复 `prepare_runtime_writing_note_catalog` 未接受前端传入的 `scope: "live"` 导致准备请求被拒的问题。
- 修复 `query_runtime_writing_note_catalog` 因硬编码旧版排序键版本号导致升级 ICU4X 后报 `writing_note_catalog_version` 的问题，改为校验宿主提供的非空排序键版本。
