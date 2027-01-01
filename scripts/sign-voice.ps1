param([Parameter(Mandatory)][string]$Zip,[Parameter(Mandatory)][string]$Version)
$ErrorActionPreference = 'Stop'
if ($Version -cnotmatch '^v\d+\.\d+\.\d+-voice\.\d+$') { throw 'Expected a Voice version' }
$path = (Resolve-Path -LiteralPath $Zip).Path
$params = New-Object System.Security.Cryptography.CspParameters(24)
$params.KeyContainerName = 'Piik-Voice-Releases-2027'
$params.Flags = [Security.Cryptography.CspProviderFlags]::UseExistingKey
$rsa = [Security.Cryptography.RSACryptoServiceProvider]::new($params)
try {
    $expected = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'voice-release-public.xml'))
    if ($rsa.ToXmlString($false) -cne $expected) { throw 'Signing key mismatch' }
    $data = @{ version = $Version; sha256 = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash } | ConvertTo-Json -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes($data)
    $json = @{ payload = [Convert]::ToBase64String($bytes); signature = [Convert]::ToBase64String($rsa.SignData($bytes,'SHA256')) } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText((Join-Path (Split-Path -LiteralPath $path) 'voice-windows.json'),$json)
} finally { $rsa.Dispose() }
