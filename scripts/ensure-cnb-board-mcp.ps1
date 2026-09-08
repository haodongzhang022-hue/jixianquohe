# ensure-cnb-board-mcp.ps1 — 幂等确保 cnb-board-mcp 挂载块存在（防外部覆盖丢失）
$patch = 'E:/1shuju/dsh-home/profiles/web/cordis.patch.yml'
$content = Get-Content $patch -Raw
if ($content -match 'cnb-board-mcp') {
  Write-Output 'cnb-board-mcp 已存在'
} else {
  $block = @'

- insert:
    - id: cnb-board-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: cnbboard
        transport: stdio
        command: 'D:/1ruanjian/1.kaifa/conda251011/envs/bian/python.exe'
        args:
          - '-c'
          - 'import sys; sys.path.insert(0,"E:/CNBcool/services/cnb-board-api"); import mcp_server; mcp_server.serve_stdio()'
        cwd: 'E:/CNBcool/services/cnb-board-api'
        failOnStartupError: false
        toolCallTimeoutMs: 15000
'@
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
