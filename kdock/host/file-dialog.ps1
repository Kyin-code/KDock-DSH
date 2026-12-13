# Native file / folder picker for the KDock panel.
# Emits JSON: {"path": "..."} | {"paths": ["..."]} | {"path": null}
param(
    [string]$Mode = 'open',
    [string]$Title = 'KDock',
    [string]$Filter = 'All files|*.*',
    [string]$DefaultPath = '',
    [int]$Directory = 0,
    [int]$Multiple = 0
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms | Out-Null
$result = @{ path = $null }
try {
    if ($Directory -ne 0) {
        $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
        $dialog.Description = $Title
        if ($DefaultPath) { $dialog.SelectedPath = $DefaultPath }
        if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
            $result.path = $dialog.SelectedPath
        }
    }
    elseif ($Mode -eq 'save') {
        $dialog = New-Object System.Windows.Forms.SaveFileDialog
        $dialog.Title = $Title
        $dialog.Filter = $Filter
        if ($DefaultPath) { $dialog.FileName = $DefaultPath }
        if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
            $result.path = $dialog.FileName
        }
    }
    else {
        $dialog = New-Object System.Windows.Forms.OpenFileDialog
        $dialog.Title = $Title
        $dialog.Filter = $Filter
        $dialog.Multiselect = ($Multiple -ne 0)
        if ($DefaultPath) { $dialog.InitialDirectory = $DefaultPath }
        if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
            if ($Multiple -ne 0) { $result.paths = @($dialog.FileNames) }
            else { $result.path = $dialog.FileName }
        }
    }
} catch {
    $result.error = $_.Exception.Message
}
$result | ConvertTo-Json -Compress
