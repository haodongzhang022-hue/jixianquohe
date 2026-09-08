$py = 'D:/1ruanjian/1.kaifa/conda251011/envs/bian/python.exe'
if (-not (Test-Path $py)) { $py = 'python' }
& $py 'E:/CNBcool/services/cnb-board-api/app.py'
