<#
.SYNOPSIS
    Creates a Windows Desktop shortcut for Koda with the custom Koda icon.
#>
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Desktop = [Environment]::GetFolderPath("Desktop")
$ShortcutPath = Join-Path $Desktop "Koda.lnk"

$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = Join-Path $RepoRoot "Koda.bat"
$Shortcut.WorkingDirectory = $RepoRoot
$Shortcut.IconLocation = Join-Path $RepoRoot "frontend\public\koda.ico"
$Shortcut.Description = "Koda — Local API Workspace"
$Shortcut.Save()

Write-Host "Created Desktop shortcut: $ShortcutPath" -ForegroundColor Green
