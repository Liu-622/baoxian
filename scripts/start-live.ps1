# 保鲜 · 带实时核验能力启动（PowerShell）
#
# 用法（在 baoxian 目录下执行）：
#   powershell -ExecutionPolicy Bypass -File scripts\start-live.ps1
#
# key 从同目录上一级的 .env.local 读取 —— 打开那个文件，
# 在 MODEL_API_KEY= 后面填上你的 key 即可。
# 若 .env.local 里没填，脚本会退回到「运行时粘贴」模式（输入不回显）。
#
# key 只注入本进程的环境变量，不进命令行参数、不留 PowerShell 历史。
# .env.local 已被 .gitignore 忽略。

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectDir = Split-Path -Parent $ScriptDir
$EnvFile = Join-Path $ProjectDir ".env.local"

# ---- 解析 .env.local ----
$Conf = @{}
if (Test-Path $EnvFile -PathType Leaf) {
    foreach ($line in Get-Content $EnvFile -Encoding UTF8) {
        $t = $line.Trim()
        if ($t -eq "" -or $t.StartsWith("#")) { continue }
        $i = $t.IndexOf("=")
        if ($i -lt 1) { continue }
        $k = $t.Substring(0, $i).Trim()
        $v = $t.Substring($i + 1).Trim()
        # 去掉用户可能习惯性加上的引号
        if ($v.Length -ge 2) {
            if (($v.StartsWith('"') -and $v.EndsWith('"')) -or
                ($v.StartsWith("'") -and $v.EndsWith("'"))) {
                $v = $v.Substring(1, $v.Length - 2)
            }
        }
        if ($k -ne "") { $Conf[$k] = $v }
    }
} else {
    Write-Host ".env.local not found - will prompt for the key." -ForegroundColor Yellow
}

# ---- 取 key：文件优先，否则提示输入 ----
$Key = $Conf["MODEL_API_KEY"]
if ([string]::IsNullOrWhiteSpace($Key)) {
    Write-Host "MODEL_API_KEY is empty in .env.local." -ForegroundColor Yellow
    Write-Host "Either fill it in that file, or paste it now." -ForegroundColor Yellow
    Write-Host ""
    $Secure = Read-Host "Paste DeepSeek API key (input hidden, Enter to abort)" -AsSecureString
    $Key = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
        [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure))
    $KeySource = "prompt"
} else {
    $KeySource = ".env.local"
}

if ([string]::IsNullOrWhiteSpace($Key)) {
    Write-Host ""
    Write-Host "No key provided. Aborted." -ForegroundColor Red
    Write-Host ("Fill MODEL_API_KEY in: " + $EnvFile) -ForegroundColor Yellow
    exit 1
}

# 只做长度提示，绝不打印内容
if ($Key.Length -lt 20) {
    Write-Host ("Warning: key looks short ({0} chars), possibly incomplete." -f $Key.Length) -ForegroundColor Yellow
}

# ---- 注入环境变量（文件缺省值兜底）----
function Pick([string]$Name, [string]$Default) {
    $v = $Conf[$Name]
    if ([string]::IsNullOrWhiteSpace($v)) { return $Default }
    return $v
}

$env:MODEL_API_KEY   = $Key
$env:MODEL_API_BASE  = Pick "MODEL_API_BASE"  "https://api.deepseek.com"
$env:MODEL_NAME      = Pick "MODEL_NAME"      "deepseek-chat"
$env:PORT            = Pick "PORT"            "8731"
$env:SEARCH_PROVIDER = Pick "SEARCH_PROVIDER" "ddg"
$env:AUTO_LIVE_MAX   = Pick "AUTO_LIVE_MAX"   "12"
$env:AUTO_LIVE_CONC  = Pick "AUTO_LIVE_CONC"  "3"
$env:AUTO_LIVE_BUDGET_MS = Pick "AUTO_LIVE_BUDGET_MS" "240000"

$SearchKey = $Conf["SEARCH_API_KEY"]
if (-not [string]::IsNullOrWhiteSpace($SearchKey)) { $env:SEARCH_API_KEY = $SearchKey }

Write-Host ""
Write-Host ("Model    : " + $env:MODEL_NAME + "  @ " + $env:MODEL_API_BASE) -ForegroundColor Cyan
Write-Host ("Search   : " + $env:SEARCH_PROVIDER) -ForegroundColor Cyan
Write-Host ("Port     : " + $env:PORT) -ForegroundColor Cyan
Write-Host ("Key      : loaded from " + $KeySource + " (length " + $Key.Length + ", value hidden)") -ForegroundColor DarkGray
Write-Host ""

node (Join-Path $ProjectDir "server\index.js")
