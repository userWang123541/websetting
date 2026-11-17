# 判断是否需要重新构建：out 缺失，或 src 下有比 out/main/index.js 更新的源码/资源。
# 需要构建 -> exit 1；无需构建 -> exit 0。
Set-Location -Path (Split-Path -Parent $PSScriptRoot)
$out = Join-Path (Get-Location) 'out\main\index.js'
if (-not (Test-Path -LiteralPath $out)) { exit 1 }
$outTime = (Get-Item -LiteralPath $out).LastWriteTime
$newer = Get-ChildItem -Path 'src' -Recurse -File -Include *.ts, *.vue, *.css, *.html, *.png |
  Where-Object { $_.LastWriteTime -gt $outTime } |
  Select-Object -First 1
if ($newer) { exit 1 }
exit 0
