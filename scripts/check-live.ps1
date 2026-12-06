# 保鲜 · 实时核验链路自检（PowerShell）
#
# 用法（在 baoxian 目录下执行）：
#   powershell -ExecutionPolicy Bypass -File scripts\check-live.ps1
#
# 与 start-live.ps1 共用 .env.local，只跑自检不启动服务。

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectDir = Split-Path -Parent $ScriptDir
$EnvFile = Join-Path $ProjectDir ".env.local"

$Conf = @{}
if (Test-Path $EnvFile -PathType Leaf) {
    foreach ($line in Get-Content $EnvFile -Encoding UTF8) {
        $t = $line.Trim()
        if ($t -eq "" -or $t.StartsWith("#")) { continue }
        $i = $t.IndexOf("=")
        if ($i -lt 1) { continue }
        $k = $t.Substring(0, $i).Trim()
        $v = $t.Substring($i + 1).Trim()
        if ($v.Length -ge 2) {
            if (($v.StartsWith('"') -and $v.EndsWith('"')) -or
                ($v.StartsWith("'") -and $v.EndsWith("'"))) {
                $v = $v.Substring(1, $v.Length - 2)
            }
        }
        if ($k -ne "") { $Conf[$k] = $v }
    }
}

$Key = $Conf["MODEL_API_KEY"]
if ([string]::IsNullOrWhiteSpace($Key)) {
    $Secure = Read-Host "Paste DeepSeek API key (input hidden, Enter to skip)" -AsSecureString
    $Key = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
        [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure))
}

function Pick([string]$Name, [string]$Default) {
    $v = $Conf[$Name]
    if ([string]::IsNullOrWhiteSpace($v)) { return $Default }
    return $v
}

if (-not [string]::IsNullOrWhiteSpace($Key)) { $env:MODEL_API_KEY = $Key }
$env:MODEL_API_BASE  = Pick "MODEL_API_BASE"  "https://api.deepseek.com"
$env:MODEL_NAME      = Pick "MODEL_NAME"      "deepseek-chat"
$env:SEARCH_PROVIDER = Pick "SEARCH_PROVIDER" "ddg"

$SearchKey = $Conf["SEARCH_API_KEY"]
if (-not [string]::IsNullOrWhiteSpace($SearchKey)) { $env:SEARCH_API_KEY = $SearchKey }

if ([string]::IsNullOrWhiteSpace($Key)) {
    Write-Host "No model key - model-related checks will show SKIP." -ForegroundColor Yellow
}

Write-Host ""
Write-Host ("Self-check: model=" + $env:MODEL_NAME + " search=" + $env:SEARCH_PROVIDER) -ForegroundColor Cyan
Write-Host ""

node (Join-Path $ProjectDir "scripts\check-live.js")
