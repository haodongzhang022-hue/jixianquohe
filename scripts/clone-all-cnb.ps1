
$ErrorActionPreference = 'Continue'
$base = 'E:/CNBcool/mirror'
$log = 'E:/CNBcool/mirror/.clone-log.txt'
"=== 批量克隆开始 $(Get-Date -Format o) ===" | Out-File $log -Encoding utf8
$names = @('zhuanyemishutuan','hanghangchuzhuangyuan','cangkutongyongzhichiku','zhishidiantiku','dongjiagoushi','youxikaifaxilieagent','shengxuezhidao','jixianquohe','youhuacangkugoujian','dsh-OpenLiulan','tongyongyuanjiagoshikuangjia','kuahangyetongyongjiagoushituandui','xinxichidu','sousuozengqiang','yutouzhuanyong','fenbushijiaohu','bendidsh','chengjiedaima','shikongxinxixuliejiucuo','orca-jiedan-dong','hua-xiao-ce','yunduanjiaohu','jichuyuansuyanshengxiaoshuo','huoqujiazhixinxi','hua-xiao-ma','hua-lao-yan','huashu-design','huarec')
$ok = @(); $fail = @()
foreach ($n in $names) {
  $dir = Join-Path $base $n
  try {
    if (Test-Path (Join-Path $dir '.git')) {
      Push-Location $dir
      git fetch --all --prune 2>&1 | Out-Null
      git pull --ff-only 2>&1 | Out-Null
      Pop-Location
      "[OK-fetch] $n" | Out-File $log -Append -Encoding utf8
      $ok += $n
    } else {
      Push-Location $base
      git clone "https://cnb.cool/dongdongxiaozu/$n" $n 2>&1 | Out-Null
      Pop-Location
      if (Test-Path (Join-Path $dir '.git')) {
        "[OK-clone] $n" | Out-File $log -Append -Encoding utf8
        $ok += $n
      } else {
        "[FAIL-clone] $n" | Out-File $log -Append -Encoding utf8
        $fail += $n
      }
    }
  } catch {
    "[ERR] $n : $($_.Exception.Message)" | Out-File $log -Append -Encoding utf8
    $fail += $n
  }
}
"=== 完成: OK=$($ok.Count) FAIL=$($fail.Count) ===" | Out-File $log -Append -Encoding utf8
if ($fail.Count -gt 0) { "FAILED: $($fail -join ',')" | Out-File $log -Append -Encoding utf8 }
