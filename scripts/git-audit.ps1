
$res = @()
Get-ChildItem E:/CNBcool/mirror -Directory | ForEach-Object {
  $n = $_.Name
  Push-Location $_.FullName
  try {
    $branch = git branch --show-current 2>$null
    $status = git status --porcelain 2>$null | Measure-Object | Select-Object -ExpandProperty Count
    $last = git log -1 --format=%cd --date=iso 2>$null
    $up = git rev-parse --abbrev-ref '@{u}' 2>$null
    $ahead = 0; $behind = 0
    if ($up) {
      $ahead = git rev-list --count 'HEAD..@{u}' 2>$null; if (-not $ahead) { $ahead = 0 }
      $behind = git rev-list --count '@{u}..HEAD' 2>$null; if (-not $behind) { $behind = 0 }
    }
    $res += [PSCustomObject]@{ name=$n; branch=$branch; dirty=[string]$status; last=[string]$last; ahead=$ahead; behind=$behind }
  } catch {}
  Pop-Location
}
$res | ConvertTo-Json -Depth 3 | Out-File E:/CNBcool/registry/.git-audit.json -Encoding utf8
