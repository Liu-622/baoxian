' 开机自启：在当前用户的 Run 注册表项里登记启动器。
' 不需要管理员权限；登录后自动运行，窗口隐藏。
' 卸载时删掉同名的 Run 值即可。

Option Explicit

Dim shell, fso, scriptDir, projectDir, vbsPath, runKey, cmd
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
projectDir = fso.GetParentFolderName(scriptDir)
vbsPath = scriptDir & "\start-hidden.vbs"

If Not fso.FileExists(vbsPath) Then
    WScript.Echo "missing: " & vbsPath
    WScript.Quit 1
End If

runKey = "HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run"
cmd = "wscript.exe """ & vbsPath & """"

shell.RegWrite runKey & "\BaoxianService", cmd, "REG_SZ"

WScript.Echo "registered: " & runKey & "\BaoxianService"
WScript.Echo "    value: " & cmd
