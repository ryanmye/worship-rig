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
; the app updated itself (src/update): it is opened again
Filename: "{app}\Worship Rig.exe"; Flags: nowait; Check: Updating

[Code]
// The app starts this setup as its last act when the user pressed "Update and restart":
//   /RIGUPDATE=1 /RIGPID=<its process>   wait until it is gone, install without questions, open the new one, and leave one
//                                        line in update-result.txt, which the app reads at its next start
// Should it not work out, the version that is there is opened again.
const
  SYNCHRONIZE = $00100000;
var
  Installed: Boolean;

function OpenProcess(Access: DWORD; Inherit: BOOL; Pid: DWORD): THandle; external 'OpenProcess@kernel32.dll stdcall';
function WaitForSingleObject(H: THandle; Ms: DWORD): DWORD; external 'WaitForSingleObject@kernel32.dll stdcall';
function CloseHandle(H: THandle): BOOL; external 'CloseHandle@kernel32.dll stdcall';

function Updating: Boolean;
begin
  Result := ExpandConstant('{param:RIGUPDATE|0}') = '1';
end;

function InitializeSetup: Boolean;
var
  App: THandle;
  I: Integer;
begin
  Result := True;
  if not Updating then Exit;
  App := OpenProcess(SYNCHRONIZE, False, StrToIntDef(ExpandConstant('{param:RIGPID|0}'), 0));
  if App <> 0 then begin
    WaitForSingleObject(App, 60000);
    CloseHandle(App);
  end;
  // another copy of the app may be open (the zip's): it is asked nothing, and this waits no longer than a minute
  for I := 1 to 600 do begin
    if not CheckForMutexes('WorshipRigRunning') then Exit;
    Sleep(100);
  end;
end;

procedure Leave(Line: String);
var
  Dir: String;
begin
  Dir := ExpandConstant('{localappdata}\Worship Rig');
  ForceDirectories(Dir);
  SaveStringToFile(Dir + '\update-result.txt', Line + #13#10, False);
end;

procedure CurStepChanged(Step: TSetupStep);
begin
  if Step <> ssPostInstall then Exit;
  Installed := True;
  if Updating then Leave('ok {#Version}');
end;

procedure DeinitializeSetup;
var
  Code: Integer;
begin
  if Installed or not Updating then Exit;
  Leave('failed the setup did not finish');
  Exec(ExpandConstant('{localappdata}\Programs\Worship Rig\Worship Rig.exe'), '', '', SW_SHOWNORMAL, ewNoWait, Code);
end;
