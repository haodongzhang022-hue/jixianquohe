# ── 已退役（2026-10-15）· 请勿再使用 ────────────────────────────────────────────
# 退役原因（两处口径错误，会导致「本地×云端对齐」被误判）：
#   1) ahead/behind 方向相反：$ahead 算的是 'HEAD..@{u}'（= 云端独有 = 本地**落后**），
#      却命名/写盘为 ahead。面板读到就会把「本地落后 N」显示成「领先 N」。
#   2) 无 upstream 时 $ahead/$behind 保持 0 → **判不出来被写成 0（假绿）**，
#      违反唯一事实纪律 §2「判不出来 ≠ 通过」。
#   另：产物 registry/.git-audit.json 停更在 2026-09-08（28 条全 0），已随本次退役归档为
#       registry/.git-audit.json.retired-20261015。
#
# 正本已改为同目录 align-audit.mjs（口径写在文件头，产出 registry/.align-audit.json，
# 同时把 state.ahead/behind/branch/align_state 回写 registry/cnb-repos.json 供面板读取）。
# 本文件保留为**转发壳**，兼容仍在调用 scripts/git-audit.ps1 的旧入口；不再自行计算、不再写盘。
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'align-audit.mjs'
Write-Host "[git-audit] 已退役 → 转发到正本 $script" -ForegroundColor Yellow
node $script @args
exit $LASTEXITCODE
