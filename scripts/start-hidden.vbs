' Launches the Windows Admin Panel Node.js server quietly in the background
Dim fso, shell, rootDir, logPath, oldLogPath, nodeCmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
rootDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
shell.CurrentDirectory = rootDir
logPath = rootDir & "\data\server.log"
oldLogPath = rootDir & "\data\server.log.old"

' Keep server.log under 512 KB by rotating before startup
If fso.FileExists(logPath) Then
  If fso.GetFile(logPath).Size > 524288 Then
    If fso.FileExists(oldLogPath) Then fso.DeleteFile oldLogPath, True
    fso.MoveFile logPath, oldLogPath
  End If
End If

nodeCmd = "cmd /c node """ & rootDir & "\dist\server.js"" >> """ & logPath & """ 2>&1"
shell.Run nodeCmd, 0, False
