#ifndef ReleaseVersion
  #error ReleaseVersion is required
#endif
#ifndef Bundle
  #error Bundle is required
#endif

[Setup]
AppId=DaysCom.Desktop
AppName=DaysCom
AppVersion={#ReleaseVersion}
DefaultDirName={localappdata}\Programs\DaysCom
DefaultGroupName=DaysCom
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
OutputBaseFilename=DaysCom-{#ReleaseVersion}-Setup
Compression=lzma2/fast
SolidCompression=yes
UninstallDisplayIcon={app}\DaysCom.exe
DisableProgramGroupPage=yes
CloseApplications=yes
RestartApplications=no

[Files]
Source: "{#Bundle}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "__pycache__,*.pyc,DaysCom.portable,UserData"

[Icons]
Name: "{autoprograms}\DaysCom"; Filename: "{app}\DaysCom.exe"

[Run]
Filename: "{app}\DaysCom.exe"; Description: "Launch DaysCom"; Flags: nowait postinstall skipifsilent
