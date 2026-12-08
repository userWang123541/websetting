Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;

public static class IconEdgeCleaner {
    public static void Clean(string sourcePath, string targetPath) {
        using (var source = new Bitmap(sourcePath))
        using (var result = new Bitmap(source.Width, source.Height, PixelFormat.Format32bppArgb)) {
            double inset = source.Width * 0.005;
            double radius = source.Width * 0.23;
            double left = inset + radius;
            double right = source.Width - inset - radius;
            double top = inset + radius;
            double bottom = source.Height - inset - radius;
            for (int y = 0; y < source.Height; y++) {
                for (int x = 0; x < source.Width; x++) {
                    double dx = x < left ? left - x : x > right ? x - right : 0;
                    double dy = y < top ? top - y : y > bottom ? y - bottom : 0;
                    double coverage = Math.Max(0, Math.Min(1, radius - Math.Sqrt(dx * dx + dy * dy) + 0.5));
                    if (coverage == 0) continue;
                    Color color = source.GetPixel(x, y);
                    int alpha = (int)Math.Round(color.A * coverage);
                    result.SetPixel(x, y, Color.FromArgb(alpha, color.R, color.G, color.B));
                }
            }
            result.Save(targetPath, ImageFormat.Png);
        }
    }
}
'@ -ReferencedAssemblies System.Drawing

$root = Join-Path $PSScriptRoot '..'
$source = Join-Path $root 'resources\qingyue-icon-source.png'
$target = Join-Path $root 'resources\qingyue-icon.png'
[IconEdgeCleaner]::Clean($source, $target)
Copy-Item -LiteralPath $target -Destination (Join-Path $root 'src\renderer\src\assets\qingyue-icon.png') -Force
