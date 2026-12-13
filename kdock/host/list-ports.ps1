# Enumerate serial ports with the same fields KDock's Rust `list_ports` returns.
# Output: one JSON array. Uses the registry/CIM through Windows PowerShell 5.1
# because Windows PowerShell owns System.IO.Ports without an extra module.
$ErrorActionPreference = 'SilentlyContinue'
$result = @()
try {
    $names = [System.IO.Ports.SerialPort]::GetPortNames()
} catch {
    $names = @()
}
if (-not $names -or $names.Count -eq 0) {
    # Fall back to the device map when the IO.Ports assembly is unavailable.
    $map = Get-ItemProperty -Path 'HKLM:\HARDWARE\DEVICEMAP\SERIALCOMM' -ErrorAction SilentlyContinue
    if ($map) {
        $names = @($map.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object { [string]$_.Value })
    }
}
$devices = @()
try {
    $devices = @(Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '\(COM\d+\)' })
} catch {
    $devices = @()
}
foreach ($name in ($names | Sort-Object -Unique)) {
    $device = $devices | Where-Object { $_.Name -like "*($name)*" } | Select-Object -First 1
    $description = $null
    $friendly = $null
    $manufacturer = $null
    $serial = $null
    if ($device) {
        $friendly = $device.Name
        $description = $device.Description
        if (-not $description) { $description = $device.Name }
        $manufacturer = $device.Manufacturer
    }
    $result += [pscustomobject]@{
        port_name     = [string]$name
        port_type     = 'unknown'
        description   = $description
        friendly      = $friendly
        manufacturer  = $manufacturer
        serial_number = $serial
        vid           = $null
        pid           = $null
    }
}
$result | ConvertTo-Json -Compress -Depth 4
