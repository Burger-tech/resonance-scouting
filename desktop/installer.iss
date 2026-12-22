; The Windows installer. build.py runs it: ISCC /DVersion=x.y.z installer.iss
; Per user, so it never asks for an administrator. Setting up WSL does, later and only for local AI.
#ifndef Version
  #error Run build.py
#endif

[Setup]
; Never change AppId: it's how a new version finds the old one.
AppId={{7C0E3B52-5A0B-4E0C-9C0B-0B6D1B0A9068}
AppName=Resonance Desktop
AppVersion={#Version}
AppVerName=Resonance Desktop {#Version}
AppPublisher=Resonance Scouting
AppPublisherURL=https://scout.chatfieldrobotics.org/
AppSupportURL=https://scout.chatfieldrobotics.org/docs/troubleshooting/
VersionInfoVersion={#Version}
PrivilegesRequired=lowest
DefaultDirName={autopf}\Resonance Desktop
DisableProgramGroupPage=yes
DisableDirPage=auto
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=modern
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\Resonance.exe
UninstallDisplayName=Resonance Desktop
OutputDir=dist
OutputBaseFilename=Resonance-Setup-Windows-x64
Compression=lzma2/max
SolidCompression=yes
CloseApplications=yes
RestartApplications=no

[Messages]
ConfirmUninstall=Remove %1? This stops the GPU runner, and disconnects the AI account on this computer.

[Tasks]
Name: desktopicon; Description: "Add a desktop shortcut"; Flags: unchecked

[InstallDelete]
; Nothing from an older version may be left behind for the new one to load.
Type: filesandordirs; Name: "{app}\_internal"

[Files]
Source: "dist\Resonance\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Resonance Desktop"; Filename: "{app}\Resonance.exe"
Name: "{autodesktop}\Resonance Desktop"; Filename: "{app}\Resonance.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Resonance.exe"; Parameters: "--resume"; StatusMsg: "Starting background programs..."; Flags: runhidden waituntilterminated
Filename: "{app}\Resonance.exe"; Description: "Open Resonance Desktop"; Flags: nowait postinstall skipifsilent
; The app's own updater installs silently, then expects to be opened again.
Filename: "{app}\Resonance.exe"; Flags: nowait; Check: OpenAfterUpdate

[UninstallRun]
Filename: "{app}\Resonance.exe"; Parameters: "--uninstall"; RunOnceId: "Disconnect"; Flags: runhidden waituntilterminated

[Code]
function OpenAfterUpdate: Boolean;
var
  I: Integer;
begin
  Result := False;
  if WizardSilent then
    for I := 1 to ParamCount do
      if CompareText(ParamStr(I), '/OPENAPP') = 0 then
        Result := True;
end;

{ The background program has no window, so Windows can't ask it to close. The app can. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code, I: Integer;
  Program_: String;
begin
  Result := '';
  { When the app updates itself, give its window a moment to go away. }
  for I := 1 to 40 do
    if CheckForMutexes('ResonanceDesktop') and WizardSilent then
      Sleep(250);
  Program_ := ExpandConstant('{app}\Resonance.exe');
  if FileExists(Program_) then
    if not Exec(Program_, '--pause', '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
      Result := 'The Resonance background program is still running. Wait a few seconds and try again.';
end;

function InitializeUninstall: Boolean;
var
  I: Integer;
begin
  Result := True;
  { The window may have only just been closed. }
  for I := 1 to 12 do
    if CheckForMutexes('ResonanceDesktop') then
      Sleep(250);
  while Result and CheckForMutexes('ResonanceDesktop') do
    Result := SuppressibleMsgBox('Close Resonance Desktop, then choose Retry.', mbError, MB_RETRYCANCEL, IDCANCEL) = IDRETRY;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if (CurUninstallStep = usPostUninstall) and FileExists(ExpandConstant('{localappdata}\Resonance\folders.json')) then
    SuppressibleMsgBox('The local AI’s Linux environment and models are still on this computer, so installing again is quick. '
      + 'To delete them too, see “Remove everything” in the local AI guide.', mbInformation, MB_OK, IDOK);
end;
