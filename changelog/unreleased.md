# 待发布

## 修复

- 修复 `query_runtime_writing_note_catalog` 在空页或末页返回 `nextCursor: null` 导致笔记管理解码器报 `writing_note_catalog_response_invalid` 的问题，无下一页时改为省略 `nextCursor`。
- 修复 `prepare_runtime_writing_note_catalog` 未接受前端传入的 `scope: "live"` 导致准备请求被拒的问题。
