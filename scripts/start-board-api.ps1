# 仓库根按脚本自身位置推导（$PSScriptRoot）——不写死绝对路径，本仓可整体搬走。
$root = Split-Path -Parent $PSScriptRoot
$py = $env:CNB_PYTHON
if (-not $py -or -not (Test-Path $py)) { $py = 'D:/1ruanjian/1.kaifa/conda251011/envs/bian/python.exe' }
if (-not (Test-Path $py)) { $py = 'python' }
& $py (Join-Path $root 'services/cnb-board-api/app.py')
