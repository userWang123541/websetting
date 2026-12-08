Add-Type -AssemblyName System.Drawing

$sourcePath = Join-Path $PSScriptRoot '..\resources\qingyue-icon.png'
$targetPath = Join-Path $PSScriptRoot '..\resources\qingyue.ico'
$source = [System.Drawing.Bitmap]::FromFile($sourcePath)
$bitmap = New-Object System.Drawing.Bitmap(256, 256)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$graphics.DrawImage($source, 0, 0, 256, 256)
$graphics.Dispose()
$source.Dispose()

$pngStream = New-Object System.IO.MemoryStream
$bitmap.Save($pngStream, [System.Drawing.Imaging.ImageFormat]::Png)
$bitmap.Dispose()
$png = $pngStream.ToArray()
$pngStream.Dispose()

$file = [System.IO.File]::Create($targetPath)
$writer = New-Object System.IO.BinaryWriter($file)
$writer.Write([uint16]0)
$writer.Write([uint16]1)
$writer.Write([uint16]1)
$writer.Write([byte]0)
$writer.Write([byte]0)
$writer.Write([uint16]1)
$writer.Write([uint16]32)
$writer.Write([uint32]$png.Length)
$writer.Write([uint32]22)
$writer.Write($png)
$writer.Dispose()
