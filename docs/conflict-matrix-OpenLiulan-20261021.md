# OpenLiulan 合并冲突矩阵（test/pr35 → auto/browser-ai-forge-a3d8）

- 生成：2026-10-21，SV-000008 秘书（只读探测，未改任何冲突文件）
- 方法：临时 worktree 检出默认分支，merge test/pr35（--no-commit）后统计，事后 worktree 已删除，主检出保持干净
- 性质：16 个文件全部是 **add/add**（两侧各自新增同名文件，基线无共同版本），不存在"选一边"即可的机械解
- 两侧行数含义：默认侧 = origin/auto/browser-ai-forge-a3d8，test 侧 = 本地 test/pr35（已推云端，15 个护栏提交）

| 文件 | 冲突块 | 默认侧行 | test 侧行 | 类型 | 建议处置 |
|---|---|---|---|---|---|
| .cnb.yml | 3 | 3 | 13 | CI配置 | 取默认侧骨架，合入 test 侧新增校验项 |
| CHANGELOG.md | 2 | 104 | 10 | 变更日志 | 取默认侧条目，追加 test 侧护栏变更条目 |
| DEPENDENCIES.md | 3 | 3 | 5 | 依赖说明 | 取默认侧，追加 test 侧新增依赖说明 |
| README.md | 3 | 17 | 33 | 说明文档 | 取默认侧为主，合入 test 侧新增章节 |
| docs/dsh-compat.md | 3 | 12 | 182 | 文档 | 默认侧几乎为空、test 侧 182 行 → 以 test 侧为主，合并默认侧少量增量 |
| docs/mcp-integration.md | 1 | 3 | 1 | 文档 | 小块冲突，人工两行级合并 |
| lib/index.js | 24 | 117 | 7 | 构建产物 | 不要手合：取默认侧产物，用合并后的构建脚本重跑生成 |
| package-lock.json | 2 | 3 | 5 | 锁文件 | 取默认侧 lock，改 package.json 后重新生成 |
| package.json | 3 | 3 | 5 | 依赖清单 | 取默认侧依赖 + 合入 test 侧 devDependencies 后重生成 lock |
| scripts/build-plugin.mjs | 4 | 8 | 41 | 构建脚本 | 以 test 侧为主（41行护栏版），合入默认侧新增 |
| scripts/dsh-compat-check.mjs | 5 | 4 | 8 | 兼容检查脚本 | 以 test 侧为主，合入默认侧 |
| src/dsh-schema.ts | 9 | 12 | 9 | 核心源码 | 真冲突，逐块人工整合（schema 字段并集） |
| src/dsh-types.ts | 1 | 3 | 1 | 核心源码 | 小块冲突，逐行合并 |
| src/plugin.ts | 3 | 12 | 9 | 核心源码 | 逐块人工整合 |
| test/plugin-dsh-compat.test.mjs | 3 | 12 | 9 | 测试 | 以 test 侧为主（护栏测试），对齐默认侧 API |
| test/plugin-smoke.mjs | 3 | 9 | 9 | 测试 | 两侧各半，人工合并断言 |

## 处置顺序建议
1. 先源码（src/dsh-schema.ts、src/dsh-types.ts、src/plugin.ts）→ 再脚本（scripts/*）→ 再测试（test/*）→ 最后文档与配置
2. package.json 定稿后重新生成 package-lock.json；lib/index.js 不要手合，用构建脚本重跑
3. 全部解完后：node scripts/build-plugin.mjs + npm test + scripts/dsh-compat-check.mjs 全绿再推
4. 推法：把整合结果推到 test/pr35 或新分支，走 PR 合入默认分支（默认分支受保护，不直接推）

## 现状
- test/pr35 已推云端（origin/test/pr35），本地 upstream 已设，0/0
- 本地主检出已切回默认分支 auto/browser-ai-forge-a3d8，HEAD == origin/auto/browser-ai-forge-a3d8
- 默认分支不可直推：本合并须走 PR
