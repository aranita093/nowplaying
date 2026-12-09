#define AppVersion GetEnv("APP_VERSION")
#define Workspace GetEnv("GITHUB_WORKSPACE")

[Setup]
AppId={{8B1A70D3-8D9B-4F57-8E7D-13E5D8F8D701}
AppName=NowPlaying RGB v3
AppVersion={#AppVersion}
AppPublisher=Aranita093
DefaultDirName={tmp}\\NowPlayingRGBInstaller
DisableDirPage=yes
CreateAppDir=no
Uninstallable=no
PrivilegesRequired=admin
ArchitecturesAllowed=x64
ArchitecturesInstallIn64BitMode=x64
OutputDir={#Workspace}\\overlay\\dist-installer
OutputBaseFilename=NowPlaying-RGB-v3-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
SetupLogging=yes

[Files]
Source: "{#Workspace}\\overlay\\dist\\NowPlayingOverlay-LampArray-{#AppVersion}.msix"; DestDir: "{tmp}"; DestName: "NowPlayingOverlay.msix"; Flags: ignoreversion
Source: "{#Workspace}\\NowPlaying-LampArray-Test.cer"; DestDir: "{tmp}"; DestName: "NowPlaying-LampArray-Test.cer"; Flags: ignoreversion
Source: "{#Workspace}\\installer\\Install-NowPlaying.ps1"; DestDir: "{tmp}"; DestName: "Install-NowPlaying.ps1"; Flags: ignoreversion

[Code]
function InstallMsix(): Boolean;
var
  ResultCode: Integer;
  Params: String;
  ScriptPath, PackagePath, CertificatePath: String;
begin
  ScriptPath := ExpandConstant('{tmp}\\Install-NowPlaying.ps1');
  PackagePath := ExpandConstant('{tmp}\\NowPlayingOverlay.msix');
  CertificatePath := ExpandConstant('{tmp}\\NowPlaying-LampArray-Test.cer');
  Params := '-NoProfile -ExecutionPolicy Bypass -File "' + ScriptPath +
    '" -PackagePath "' + PackagePath + '" -CertificatePath "' + CertificatePath + '"';

  if Exec(ExpandConstant('{sys}\\WindowsPowerShell\\v1.0\\powershell.exe'),
    Params, '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
  begin
    Result := (ResultCode = 0);
    if not Result then
      MsgBox('Windows no pudo instalar NowPlaying (código ' + IntToStr(ResultCode) +
        '). Revisá que tu edición de Windows admita la instalación de paquetes MSIX.',
        mbError, MB_OK);
  end
  else
  begin
    Result := False;
    MsgBox('No se pudo iniciar PowerShell para instalar NowPlaying.', mbError, MB_OK);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    if not InstallMsix() then
      Abort;
  end;
end;
