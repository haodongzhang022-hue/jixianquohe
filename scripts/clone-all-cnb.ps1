# CNB 全量克隆/同步（2026-10-20 改写：仓库清单唯一正本 = registry/cnb-repos.json，不再硬编码）
# 旧版把 28 个仓名写死在脚本里，与云端实际仓数脱钩（第二正本），已改为从 registry 派生。
$ErrorActionPreference = 'Continue'
# 仓库根：优先环境变量 CNB_ROOT，否则按脚本自身位置推导（scripts/ 的上一级）
$root = if ($env:CNB_ROOT) { $env:CNB_ROOT } else { Split-Path -Parent $PSScriptRoot }
$base = Join-Path $root 'mirror'
$regPath = Join-Path $root 'registry' 'cnb-repos.json'
$log = Join-Path $base '.clone-log.txt'
"=== 批量同步开始 $(Get-Date -Format o) ===" | Out-File $log -Encoding utf8
if (-not (Test-Path $regPath)) { "[ABORT] registry 不存在: $regPath" | Out-File $log -Append -Encoding utf8; exit 1 }
$reg = Get-Content $regPath -Raw -Encoding utf8 | ConvertFrom-Json
$names = @($reg.repos | ForEach-Object { $_.name })
"[SOURCE] registry/cnb-repos.json 共 $($names.Count) 仓" | Out-File $log -Append -Encoding utf8
$ok = @(); $fail = @(); $skip = @()
foreach ($n in $names) {
  $dir = Join-Path $base $n
  try {
    if (Test-Path (Join-Path $dir '.git')) {
      $isRepo = (git -C $dir rev-parse --is-inside-work-tree 2>$null)
      if ($isRepo -ne 'true') { "[SKIP-notgit] $n" | Out-File $log -Append -Encoding utf8; $skip += $n; continue }
      $head = (git -C $dir rev-parse --verify HEAD 2>$null)
      if (-not $head) { "[SKIP-empty] $n (云端空仓/无 commit)" | Out-File $log -Append -Encoding utf8; $skip += $n; continue }
      git -C $dir fetch --all --prune 2>&1 | Out-Null
      $branch = (git -C $dir rev-parse --abbrev-ref HEAD 2>$null)
      git -C $dir merge --ff-only "origin/$branch" 2>&1 | Out-Null
      "[OK-fetch] $n ($branch)" | Out-File $log -Append -Encoding utf8
      $ok += $n
    } else {
      git clone "https://cnb.cool/dongdongxiaozu/$n.git" $dir 2>&1 | Out-Null
      if (Test-Path (Join-Path $dir '.git')) { "[OK-clone] $n" | Out-File $log -Append -Encoding utf8; $ok += $n }
      else { "[FAIL-clone] $n" | Out-File $log -Append -Encoding utf8; $fail += $n }
    }
  } catch {
    "[ERR] $n : $($_.Exception.Message)" | Out-File $log -Append -Encoding utf8
    $fail += $n
  }
}
"=== 完成: OK=$($ok.Count) SKIP=$($skip.Count) FAIL=$($fail.Count) / registry=$($names.Count) ===" | Out-File $log -Append -Encoding utf8
if ($fail.Count -gt 0) { "FAILED: $($fail -join ',')" | Out-File $log -Append -Encoding utf8 }
