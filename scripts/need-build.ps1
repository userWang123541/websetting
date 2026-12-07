# 判断是否需要重新构建：out 缺失，或 src/server 源码、构建配置比 out/main/index.js 更新。
# 需要构建 -> exit 1；无需构建 -> exit 0。
Set-Location -Path (Split-Path -Parent $PSScriptRoot)
$out = Join-Path (Get-Location) 'out\main\index.js'
if (-not (Test-Path -LiteralPath $out)) { exit 1 }
$outTime = (Get-Item -LiteralPath $out).LastWriteTime
$inputs = @()
$inputs += Get-ChildItem -Path 'src' -Recurse -File -Include *.ts, *.vue, *.css, *.html, *.png
$inputs += Get-ChildItem -Path 'server' -File -Filter '*.cjs'
foreach ($f in @('electron.vite.config.ts', 'package.json')) {
  if (Test-Path -LiteralPath $f) { $inputs += Get-Item -LiteralPath $f }
}
$newer = $inputs |
  Where-Object { $_.LastWriteTime -gt $outTime } |
  Select-Object -First 1
if ($newer) { exit 1 }
exit 0
