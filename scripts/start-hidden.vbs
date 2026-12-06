' 开机静默启动保鲜服务：隐藏窗口调用 scripts\autostart.cmd
' 由 Windows 启动文件夹的快捷方式调用
Option Explicit

Dim fso, shell, scriptDir, projectDir, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
projectDir = fso.GetParentFolderName(scriptDir)

cmd = "cmd.exe /c """ & scriptDir & "\autostart.cmd"""
shell.CurrentDirectory = projectDir
shell.Run cmd, 0, False
