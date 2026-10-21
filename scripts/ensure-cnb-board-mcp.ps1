# ensure-cnb-board-mcp.ps1 — 幂等确保 cnb-board-mcp 挂载块存在（防外部覆盖丢失）
$patch = 'E:/1shuju/dsh-home/profiles/web/cordis.patch.yml'
$content = Get-Content $patch -Raw
if ($content -match 'cnb-board-mcp') {
  Write-Output 'cnb-board-mcp 已存在'
} else {
  # 仓内路径按脚本自身位置推导（$PSScriptRoot）——不写死绝对路径。
  $root = Split-Path -Parent $PSScriptRoot
  $svc = (Join-Path $root 'services/cnb-board-api') -replace '\\','/'
  $py = $env:CNB_PYTHON
  if (-not $py) { $py = 'D:/1ruanjian/1.kaifa/conda251011/envs/bian/python.exe' }
  $block = @"

- insert:
    - id: cnb-board-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: cnbboard
        transport: stdio
        command: '$py'
        args:
          - '-c'
          - 'import sys; sys.path.insert(0,\"$svc\"); import mcp_server; mcp_server.serve_stdio()'
        cwd: '$svc'
        failOnStartupError: false
        toolCallTimeoutMs: 15000
"@
  # 插到 release-control-mcp 块之后
  $anchor = '- insert:
    - id: release-control-mcp'
  $idx = $content.IndexOf($anchor)
  if ($idx -ge 0) {
    $end = $content.IndexOf("
- insert:", $idx + $anchor.Length)
    if ($end -lt 0) { $end = $content.Length }
    $updated = $content.Substring(0, $end) + $block + $content.Substring($end)
    Set-Content -Path $patch -Value $updated -Encoding utf8
    Write-Output 'cnb-board-mcp 已补挂'
  } else {
    Add-Content -Path $patch -Value $block -Encoding utf8
    Write-Output 'cnb-board-mcp 已追加（未找到锚点）'
  }
}
