' Launches the Windows Admin Panel Node.js server quietly in the background
Dim fso, shell, rootDir, nodeCmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
rootDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
shell.CurrentDirectory = rootDir
nodeCmd = "cmd /c node """ & rootDir & "\dist\server.js"" >> """ & rootDir & "\data\server.log"" 2>&1"
shell.Run nodeCmd, 0, False
