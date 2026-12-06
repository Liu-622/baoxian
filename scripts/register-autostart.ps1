# 注册「保鲜服务」开机自启计划任务。
# 用系统计划任务托管，服务不绑定任何终端会话，关掉窗口也不会停。
# 若任务已存在，会先删除再重建（幂等）。

$ErrorActionPreference = 'Stop'

# 从脚本自身位置推导项目目录，不写死含中文的路径（避免编码问题）
$ProjectDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$NodeExe    = [Environment]::GetEnvironmentVariable('BOX_AGENT_NODE')
$TaskName   = 'baoxian-service'

if (-not $NodeExe -or -not (Test-Path $NodeExe)) {
    $NodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
}
if (-not $NodeExe -or -not (Test-Path $NodeExe)) {
    throw 'node.exe not found'
}

$Script = Join-Path $ProjectDir 'scripts\autostart.mjs'
if (-not (Test-Path $Script)) { throw "missing $Script" }

Write-Host "node   = $NodeExe"
Write-Host "script = $Script"

# 已存在就先删掉，保证参数是最新的
# 注意：schtasks 在任务不存在时也会返回非 0 并往 stderr 写东西，
# 在 ErrorActionPreference=Stop 下会被当成异常，所以这里单独容忍。
$ErrorActionPreference = 'Continue'
$existing = schtasks /query /tn $TaskName 2>$null
if ($LASTEXITCODE -eq 0) {
    Write-Host "removing existing task $TaskName"
    schtasks /delete /tn $TaskName /f 2>$null | Out-Null
}
$ErrorActionPreference = 'Stop'

# 用 XML 定义：登录时启动、隐藏窗口、无限时长、失败后重启
$xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Baoxian local verification service (http://127.0.0.1:8731)</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>3</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>$NodeExe</Command>
      <Arguments>"$Script"</Arguments>
      <WorkingDirectory>$ProjectDir</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"@

$tmp = Join-Path $env:TEMP 'baoxian-task.xml'
# 计划任务 XML 必须是 UTF-16
[System.IO.File]::WriteAllText($tmp, $xml, [System.Text.Encoding]::Unicode)

schtasks /create /tn $TaskName /xml $tmp /f
if ($LASTEXITCODE -ne 0) { throw "schtasks create failed: $LASTEXITCODE" }

Remove-Item $tmp -Force
Write-Host ""
Write-Host "task registered: $TaskName"
