# 接力卡 · OpenLiulan 冲突整合（test/pr35 → auto/browser-ai-forge-a3d8）

- 优先级：P1
- 目标仓：dongdongxiaozu/dsh-OpenLiulan（本地镜像 E:/CNBcool/mirror/dsh-OpenLiulan）
- 冲突矩阵：E:/CNBcool/docs/conflict-matrix-OpenLiulan-20261021.md（已随 jixianquohe PR#2 上云）
- 来源：SV-000008 秘书 · 2026-10-21
- 交接方式：整合结果推到 test/pr35 或新分支，走 PR 合入默认分支（默认分支受保护，不可直推）

## 任务书

按矩阵逐文件解 16 个 add/add 冲突（两侧各自新增同名文件，基线无共同版本，**不存在机械选边**）。
处置顺序：src/dsh-schema.ts、src/dsh-types.ts、src/plugin.ts → scripts/* → test/* → 文档与配置。
package.json 定稿后重新生成 package-lock.json；lib/index.js 不手合，用 node scripts/build-plugin.mjs 重跑生成。

## 验收标准

- node scripts/build-plugin.mjs 成功
- npm test 全绿（含 test/plugin-dsh-compat.test.mjs 护栏测试）
- scripts/dsh-compat-check.mjs 通过
- 16 个文件全部解完，无冲突标记残留
- 以 PR 形式提交，默认分支不被直推

## 产物

- 整合分支 + PR 链接
- 逐文件解法说明（是否与矩阵建议一致，不一致处写明理由）

## 接手角色

架构·开发
