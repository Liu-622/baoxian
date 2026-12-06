# 保鲜 · 插件一键安装（Windows / PowerShell）
#
# 为什么需要这个脚本：
#   Chromium 系浏览器加载「解压目录」形式的插件时，是按【路径】记住它的。
#   路径含中文、含空格、放在临时区或下载区，都会让插件在重启后被丢弃。
#   本脚本把插件复制到一个固定的纯英文路径，再打开浏览器扩展页，避免这类问题。
#
# 用法（在 baoxian 目录下）：
#   powershell -ExecutionPolicy Bypass -File scripts\install-extension.ps1
#
# 可选参数：
#   -TargetDir "D:\my-ext"   自定义安装目录（必须纯英文、无空格）
#   -Browser edge|chrome     指定打开哪个浏览器的扩展页（默认 edge）

[CmdletBinding()]
param(
    [string]$TargetDir = "C:\baoxian-ext",
    [ValidateSet('edge', 'chrome')]
    [string]$Browser = 'edge'
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.Encoding]::UTF8

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectDir = Split-Path -Parent $scriptDir
$sourceDir = Join-Path $projectDir 'extension'

Write-Host ""
Write-Host "保鲜 · 插件安装" -ForegroundColor Cyan
Write-Host ("=" * 52)

# ---- 1. 检查源码目录 ----
if (-not (Test-Path (Join-Path $sourceDir 'manifest.json'))) {
    Write-Host "[x] 找不到 extension\manifest.json" -ForegroundColor Red
    Write-Host "    请确认在完整的项目目录里运行本脚本。"
    exit 1
}
Write-Host "[1/4] 源目录检查通过"

# ---- 2. 检查目标路径是否安全 ----
if ($TargetDir -match '[^\x00-\x7F]') {
    Write-Host "[x] 目标目录含非 ASCII 字符：$TargetDir" -ForegroundColor Red
    Write-Host "    改用纯英文路径，例如 -TargetDir `"D:\baoxian-ext`""
    exit 1
}
if ($TargetDir -match '\s') {
    Write-Host "[x] 目标目录含空格：$TargetDir" -ForegroundColor Red
    Write-Host "    改用无空格路径，例如 -TargetDir `"D:\baoxian-ext`""
    exit 1
}
Write-Host "[2/4] 目标路径检查通过：$TargetDir"

# ---- 3. 复制（先清空旧内容，避免残留备份文件干扰清单解析）----
if (Test-Path $TargetDir) {
    Get-ChildItem -Path $TargetDir -Force | Remove-Item -Recurse -Force
    Write-Host "[3/4] 已清空旧目录"
} else {
    New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
    Write-Host "[3/4] 已创建目录"
}

Copy-Item -Path (Join-Path $sourceDir '*') -Destination $TargetDir -Recurse -Force

# 只保留插件本体，防止备份文件混入。
# 注意 manifest.json 的副本会让浏览器误判清单，命名变体一并清除。
Get-ChildItem -Path $TargetDir -Force |
    Where-Object { $_.Name -match '\.(bak|backup|old|orig|original|tmp|swp)([-.].*)?$' -or $_.Name -match '~$' } |
    Remove-Item -Recurse -Force

$count = (Get-ChildItem -Path $TargetDir -File).Count
Write-Host "      复制完成，共 $count 个文件"

# ---- 4. 运行体检 ----
Write-Host "[4/4] 运行安装体检"
Write-Host ("-" * 52)
& node (Join-Path $scriptDir 'check-extension.mjs') --ext-dir $TargetDir

# ---- 5. 打开扩展页 ----
$url = if ($Browser -eq 'edge') { 'edge://extensions/' } else { 'chrome://extensions/' }
$exe = if ($Browser -eq 'edge') {
    "$env:ProgramFiles(x86)\Microsoft\Edge\Application\msedge.exe"
} else {
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
}

Write-Host ""
Write-Host ("=" * 52)
Write-Host "接下来在浏览器里操作（只需一次）：" -ForegroundColor Yellow
Write-Host "  1. 开启「开发人员模式」"
if ($Browser -eq 'edge') {
    Write-Host "     Edge：开关在左侧边栏"
} else {
    Write-Host "     Chrome：开关在右上角"
}
Write-Host "  2. 点击「加载解压缩的扩展程序」（Chrome 显示为「加载已解压的扩展程序」）"
Write-Host "  3. 选择目录："
Write-Host "     $TargetDir" -ForegroundColor Green
Write-Host ""
Write-Host "插件 ID 固定为 pedcefpigebgfljpeaekbdhpdggcljgc"
Write-Host "无论装在哪台电脑、哪个目录，ID 都不变，配置不会丢。"

if (Test-Path $exe) {
    Start-Process $exe $url
    Write-Host ""
    Write-Host "已打开 $Browser 扩展页。" -ForegroundColor Cyan
} else {
    Write-Host ""
    Write-Host "未找到 $Browser 可执行文件，请手动打开 $url" -ForegroundColor Yellow
}
