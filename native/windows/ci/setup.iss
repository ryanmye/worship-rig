; The installer (Inno Setup): for this person only, no administrator, a Start-menu entry, and an uninstaller that
; takes away what it put there and nothing else: songs, backups, recordings and samples are in other folders.
; ISCC /DVersion=... /DNumbers=2.9.0 /DStage=<folder with Worship Rig.exe> /DOut=<folder> /DName=<file> setup.iss
[Setup]
AppId={{6C1A5D0E-52A4-4B7C-9C41-0B6E6D1B7A2F}
AppName=Worship Rig
AppVersion={#Version}
AppVerName=Worship Rig {#Version}
VersionInfoVersion={#Numbers}
AppPublisher=Ryan Ye
AppPublisherURL=https://github.com/ryanmye/worship-rig
AppSupportURL=https://github.com/ryanmye/worship-rig/issues
AppUpdatesURL=https://github.com/ryanmye/worship-rig/releases
PrivilegesRequired=lowest
DefaultDirName={localappdata}\Programs\Worship Rig
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableWelcomePage=no
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.19045
AppMutex=WorshipRigRunning
CloseApplications=no
SetupIconFile=..\res\app.ico
UninstallDisplayIcon={app}\Worship Rig.exe
OutputDir={#Out}
OutputBaseFilename={#Name}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern

[Messages]
WelcomeLabel2=This is an early, little-tested version. Please don't rely on it in a service yet.%n%nIt installs for you only and needs no administrator.
ConfirmUninstall=Remove Worship Rig from this PC?%n%nYour songs, backups, recordings and samples stay.

[InstallDelete]
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\docs"
Type: filesandordirs; Name: "{app}\Licenses"

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Worship Rig"; Filename: "{app}\Worship Rig.exe"; AppUserModelID: "RyanYe.WorshipRig"

[Registry]
; "Start with Windows" (Settings › PC) is the app's own entry; the uninstaller takes it away
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "Worship Rig"; Flags: uninsdeletevalue dontcreatekey

[Run]
Filename: "{app}\Worship Rig.exe"; Description: "Open Worship Rig"; Flags: nowait postinstall skipifsilent
