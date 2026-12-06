# 保鲜 · 浏览器策略允许名单（Windows / PowerShell）
#
# 为什么需要这个脚本：
#   Chromium 系浏览器把「解压目录插件」当作开发模式临时加载，
#   每次重启都可能提示「关闭开发人员模式下的扩展」或直接丢弃。
#   写进策略允许名单（ExtensionInstallAllowlist）后，浏览器不再把它当临时货处理。
#
# 重要前提（脚本会自己检查）：
#   HKCU\SOFTWARE\Policies 与 HKLM\SOFTWARE\Policies 的写权限默认只给
#   SYSTEM 和 Administrators。普通权限写入会被拒绝（Access is denied）。
#   所以本脚本必须提权运行（UAC）。
#
# 用法（在 baoxian 目录下）：
#   powershell -ExecutionPolicy Bypass -File scripts\enable-policy-allowlist.ps1
#
#   想撤销：
#   powershell -ExecutionPolicy Bypass -File scripts\enable-policy-allowlist.ps1 -Remove
#
# 可选参数：
#   -Browser edge|chrome|both   写哪个浏览器的策略（默认 both）
#   -ExtId <id>                 覆盖插件 ID（默认读 manifest 的 key 推算）
#   -Remove                     删除本脚本写入的策略
#   -NoReload                   不自动重启浏览器

[CmdletBinding()]
param(
    [ValidateSet('edge', 'chrome', 'both')]
    [string]$Browser = 'both',
    [string]$ExtId = '',
    [switch]$Remove,
    [switch]$NoReload
)

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectDir = Split-Path -Parent $scriptDir
$manifestPath = Join-Path (Join-Path $projectDir 'extension') 'manifest.json'

$KnownExtId = 'pedcefpigebgfljpeaekbdhpdggcljgc'

function Write-Step($msg) { Write-Host "  $msg" }
function Write-Ok($msg) { Write-Host "[ok] $msg" -ForegroundColor Green }
function Write-Warn2($msg) { Write-Host "[!] $msg" -ForegroundColor Yellow }
function Write-Err2($msg) { Write-Host "[x] $msg" -ForegroundColor Red }

Write-Host ""
Write-Host "保鲜 · 浏览器策略允许名单" -ForegroundColor Cyan
Write-Host ("=" * 56)

# ---- 1. 确定插件 ID ----
if (-not $ExtId) {
    if (Test-Path $manifestPath) {
        try {
            $mf = Get-Content $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($mf.key) {
                # 由 SPKI 公钥 SHA256 前 16 字节转 a-p 得到扩展 ID
                $der = [Convert]::FromBase64String($mf.key)
                $sha = [System.Security.Cryptography.SHA256]::Create().ComputeHash($der)
                $alphabet = 'abcdefghijklmnop'
                $sb = New-Object System.Text.StringBuilder
                foreach ($b in $sha[0..15]) {
                    [void]$sb.Append($alphabet[($b -shr 4)])
                    [void]$sb.Append($alphabet[($b -band 0x0F)])
                }
                $ExtId = $sb.ToString()
            }
        } catch {
            Write-Warn2 "无法从 manifest 推算 ID，改用已知 ID"
        }
    }
    if (-not $ExtId) { $ExtId = $KnownExtId }
}

Write-Host "[1/5] 插件 ID"
Write-Step $ExtId
if ($ExtId -ne $KnownExtId) {
    Write-Warn2 "推算值与本项目记录的 $KnownExtId 不一致，请确认 manifest 是否被改过"
}

# ---- 2. 检查是否已提权 ----
Write-Host "[2/5] 权限检查"
$isAdmin = $false
try {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $p = New-Object Security.Principal.WindowsPrincipal($id)
    $isAdmin = $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
} catch { $isAdmin = $false }

if (-not $isAdmin) {
    Write-Err2 "当前不是管理员权限，无法写策略注册表"
    Write-Host ""
    Write-Host "  原因：HKCU\SOFTWARE\Policies 的 ACL 只授予 SYSTEM 和 Administrators 写权限。" -ForegroundColor Gray
    Write-Host "  修法：以管理员身份重新运行本脚本。" -ForegroundColor Gray
    Write-Host ""
    Write-Host "  右键 PowerShell → 以管理员身份运行，然后执行：" -ForegroundColor Gray
    Write-Host "    cd `"$projectDir`"" -ForegroundColor White
    Write-Host "    powershell -ExecutionPolicy Bypass -File scripts\enable-policy-allowlist.ps1" -ForegroundColor White
    Write-Host ""
    exit 2
}
Write-Ok "已提权"

# ---- 3. 目标清单 ----
$targets = @()
if ($Browser -eq 'edge' -or $Browser -eq 'both') {
    $targets += @{ Name = 'Edge'; RegPath = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge' }
}
if ($Browser -eq 'chrome' -or $Browser -eq 'both') {
    $targets += @{ Name = 'Chrome'; RegPath = 'HKLM:\SOFTWARE\Policies\Google\Chrome' }
}

# ---- 4. 写入 / 删除 ----
if ($Remove) {
    Write-Host "[3/5] 撤销模式"
    foreach ($t in $targets) {
        $allowPath = Join-Path $t.RegPath 'ExtensionInstallAllowlist'
        if (Test-Path $allowPath) {
            Remove-Item -Path $allowPath -Recurse -Force
            Write-Ok "$($t.Name)：已删除 ExtensionInstallAllowlist"
        } else {
            Write-Step "$($t.Name)：未发现该策略，跳过"
        }
    }
    Write-Host "[4/5] 撤销完成"
} else {
    Write-Host "[3/5] 写入策略"
    foreach ($t in $targets) {
        if (-not (Test-Path $t.RegPath)) {
            New-Item -Path $t.RegPath -Force | Out-Null
        }
        $allowPath = Join-Path $t.RegPath 'ExtensionInstallAllowlist'
        if (-not (Test-Path $allowPath)) {
            New-Item -Path $allowPath -Force | Out-Null
        }
        # 允许名单从 1 开始编号
        $existing = Get-Item -Path $allowPath
        $nextIndex = 1
        while ($existing.GetValue("$nextIndex") -ne $null) { $nextIndex++ }

        $already = $false
        foreach ($n in $existing.GetValueNames()) {
            if ($existing.GetValue($n) -eq $ExtId) { $already = $true; break }
        }

        if ($already) {
            Write-Step "$($t.Name)：已在允许名单中，跳过"
        } else {
            New-ItemProperty -Path $allowPath -Name "$nextIndex" -Value $ExtId -PropertyType String -Force | Out-Null
            Write-Ok "$($t.Name)：已加入允许名单（$nextIndex = $ExtId）"
        }
    }
    Write-Host "[4/5] 策略写入完成"
}

# ---- 5. 校验 ----
Write-Host "[5/5] 校验"
$allOk = $true
foreach ($t in $targets) {
    $allowPath = Join-Path $t.RegPath 'ExtensionInstallAllowlist'
    if (Test-Path $allowPath) {
        $vals = (Get-Item -Path $allowPath).GetValueNames() | ForEach-Object { (Get-Item $allowPath).GetValue($_) }
        if ($vals -contains $ExtId) {
            Write-Ok "$($t.Name)：读取确认成功"
        } else {
            Write-Warn2 "$($t.Name)：策略存在但未读到本插件 ID"
            $allOk = $false
        }
    } elseif ($Remove) {
        Write-Step "$($t.Name)：已清除"
    } else {
        Write-Err2 "$($t.Name)：策略路径不存在"
        $allOk = $false
    }
}

Write-Host ""
Write-Host ("=" * 56)
if ($Remove) {
    Write-Host "撤销完成。浏览器重启后策略失效。" -ForegroundColor Cyan
} elseif ($allOk) {
    Write-Host "策略已写入。" -ForegroundColor Green
    Write-Host ""
    Write-Host "接下来：" -ForegroundColor Gray
    Write-Host "  1. 打开浏览器的 edge://policy 或 chrome://policy 页面" -ForegroundColor White
    Write-Host "  2. 点「重新加载策略」，确认 ExtensionInstallAllowlist 出现在列表里" -ForegroundColor White
    Write-Host "     Edge 应显示：来源=平台，应用于=设备，等级=强制，状态=确定" -ForegroundColor Gray
    Write-Host ""
    Write-Host "实测结论（务必读完）：" -ForegroundColor Yellow
    Write-Host "  这条策略的作用是「允许」，不是「安装」。" -ForegroundColor Gray
    Write-Host "  · 已加载的插件不会再被标记为「不受支持的开发者扩展」" -ForegroundColor Gray
    Write-Host "  · 但它不会让解压目录插件在浏览器重启后自动回来" -ForegroundColor Gray
    Write-Host "    实测：去掉 --load-extension 重启同一 profile，扩展列表为空" -ForegroundColor Gray
    Write-Host "  所以它解决的是「装了之后被降级/提示」，不解决「重启就没了」。" -ForegroundColor Gray
    Write-Host "  要做到重启自动恢复，仍需商店分发或 force_installed + crx。" -ForegroundColor Gray
} else {
    Write-Warn2 "有项目未通过校验，请查看上面输出"
    exit 1
}
Write-Host ""
