Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force -Path (Join-Path $PSScriptRoot 'icons') | Out-Null

foreach ($s in 16, 48, 128) {
    $bmp = New-Object System.Drawing.Bitmap($s, $s)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $g.Clear([System.Drawing.Color]::FromArgb(255, 14, 17, 23))

    $pw = [int][Math]::Round($s * 0.5)
    $ph = [int][Math]::Round($s * 0.64)
    $px = [int][Math]::Round(($s - $pw) / 2)
    $py = [int][Math]::Round($s * 0.15)

    $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $g.FillRectangle($white, $px, $py, $pw, $ph)

    $accent = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 79, 124, 255))
    $barH = [Math]::Max(1, [int][Math]::Round($s * 0.05))
    $rows = @(
        @(0.20, 0.68),
        @(0.38, 0.45),
        @(0.56, 0.56)
    )
    foreach ($r in $rows) {
        $x = $px + [int][Math]::Round($pw * 0.16)
        $y = $py + [int][Math]::Round($ph * $r[0])
        $w = [Math]::Max(1, [int][Math]::Round($pw * $r[1]))
        $g.FillRectangle($accent, $x, $y, $w, $barH)
    }

    $out = Join-Path $PSScriptRoot ('icons\icon' + $s + '.png')
    $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
}

Get-ChildItem (Join-Path $PSScriptRoot 'icons') | Select-Object Name, Length
