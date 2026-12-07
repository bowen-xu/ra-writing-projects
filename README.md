# ra-writing-projects

写作管理插件，初始版本为 0.1.0。源码、公开入口、资源、锁文件和测试由本工程维护。

## 独立构建

以下命令在本工程根目录执行。SDK 成品目录由其 `artifacts/sdk/latest.json`
定位，目录内包含 `sdk-artifacts.json` 和安装器。

```sh
node scripts/install-sdk.mjs /absolute/path/to/sdk-package --artifacts-only
pnpm install --frozen-lockfile
node scripts/install-sdk.mjs /absolute/path/to/sdk-package
pnpm build
pnpm typecheck
```

首次安装先复制 SDK 包，供 pnpm 读取本工程的本地依赖；安装锁文件中的依赖后，
再执行完整安装以准备自包含的 Agent 后端 SDK。SDK 安装在本工程 `.dependencies/sdk/`，
构建使用本工程的 `node_modules`，无需相邻的 Workbench 检出。`pnpm build` 生成包含 manifest、前端
资源和完整 TypeScript 能力的写作插件包，并生成 `writing_projects-0.1.0.rax` 单文件交付包，执行源码闭包、兼容、共享实例、资源和许可证
校验。已准备好全部依赖缓存时，可运行 `pnpm build --offline` 要求前端安装阶段也离线执行。

## 测试

```sh
RA_WORKBENCH_SDK_DIRECTORY=/absolute/path/to/workbench/apps/web/dist pnpm test
pnpm test:build
```

UI 测试消费 Workbench 已构建的 `/sdk/v1/`，沿用生产包相同的 external 路径映射。
纯领域测试使用本工程夹具，单插件协作测试位于 `preview/tests/`。Core 实现测试
留在 Workbench，完整产品组合验收由父仓库协调。

写作运行时通过 Core 的 TypeScript 能力与公开协议执行。Core 实现测试留在 Workbench，
完整产品组合验收由父仓库协调。

## 独立预览

`preview/` 持有完整 App、Agent Canvas、写作 Diff 及交付／恢复演示。预览及协作
测试需要先安装选定版本的公开产物，再安装 `preview/` 的依赖。

| 目录 | 公开依赖 |
|---|---|
| `preview/.dependencies/workbench-preview/` | Workbench 预览宿主 |
| `preview/.dependencies/literature-library-preview/` | 文献公开预览包 |
| `preview/.dependencies/note-manager-preview/` | 笔记公开预览包 |

SDK 依赖继续来自本工程的 `.dependencies/sdk/`。父仓库联调时，在父仓库根目录
执行 `pnpm prepare:previews` 自动准备这些公开产物与依赖。随后回到本工程选择
以下命令。

```sh
pnpm dev
pnpm --dir preview build
pnpm typecheck:preview
pnpm --dir preview test
```

公开开发模块由 `preview/public-modules.json` 列出。

## 构建缓存与产物

| 路径 | 内容 |
|---|---|
| `artifacts/plugin/latest.json` | 当前展开包、`.rax` 单文件包与回执 |
| `artifacts/preview/latest.json` | 当前公开预览包 |
| `.cache/build/` | 构建输入到已有包的索引 |
| `.cache/logs/` | 按次保存的构建日志 |
| `.cache/work/` | 隔离构建工作目录 |
| `node_modules/.vite/`、`preview/node_modules/.vite/` | Vite／Vitest 缓存 |

标准构建入口校验并复用 `artifacts/<kind>/<内容哈希>/package/` 中的完整产物，并生成同目录的 `.rax` 单文件包。
回执随产物保存。清理编译缓存后，同输入构建仍可复用已保存的当前包。

工程位于 Research Assistant 父仓库时，可在父仓库根目录运行统一清理入口。

```sh
pnpm clean:cache writing --dry-run
pnpm clean:cache writing
pnpm clean:cache writing --kind logs
```

默认清理编译缓存并保留构建索引。`--kind logs` 选择构建日志，`--kind all`
还清理构建索引及残留隔离工作目录。索引清除后，构建工具回退核对当前
`latest.json` 对应的包，其他历史输入组合可能重新构建。清理范围与命令说明见
父仓库 README 的缓存章节。
