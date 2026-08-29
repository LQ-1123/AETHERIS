#define AppName "AETHERIS Viewer"
#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif
#define Publisher "AETHERIS Medical Imaging Cloud"

[Setup]
AppId={{B1C9A28B-B414-4B4C-89B1-F38223C6406C}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher={#Publisher}
DefaultDirName={autopf}\AETHERIS Viewer
DefaultGroupName=AETHERIS Viewer
OutputDir=output
OutputBaseFilename=AETHERIS-Viewer-Remote-{#AppVersion}-x64
SetupIconFile=..\..\apps\viewer\src-tauri\icons\icon.ico
Compression=lzma2/ultra64
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
UninstallDisplayIcon={app}\AETHERIS-Viewer.exe
WizardStyle=modern

[Files]
Source: "stage-remote\AETHERIS-Viewer.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autodesktop}\AETHERIS Viewer"; Filename: "{app}\AETHERIS-Viewer.exe"; WorkingDir: "{app}"
Name: "{group}\AETHERIS Viewer"; Filename: "{app}\AETHERIS-Viewer.exe"; WorkingDir: "{app}"
Name: "{group}\卸载 AETHERIS Viewer"; Filename: "{uninstallexe}"

[Run]
Filename: "{app}\AETHERIS-Viewer.exe"; Description: "启动 AETHERIS Viewer"; Flags: nowait postinstall skipifsilent
