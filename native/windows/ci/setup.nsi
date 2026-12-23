; The installer: for this person only, no administrator, a Start-menu entry, and an uninstaller that leaves the songs.
; makensis /DVERSION=... /DSTAGE=<folder with Worship Rig.exe> /DOUT=<setup.exe> setup.nsi
Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\WorshipRig"
Name "Worship Rig"
OutFile "${OUT}"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\Worship Rig"
SetCompressor /SOLID lzma
ManifestDPIAware true
!define MUI_ICON "..\res\app.ico"
!define MUI_UNICON "..\res\app.ico"
!define MUI_WELCOMEPAGE_TITLE "Worship Rig for Windows (alpha)"
!define MUI_WELCOMEPAGE_TEXT "This is an early, little-tested version. Please don't rely on it in a service yet.$\r$\n$\r$\nIt installs for you only and needs no administrator."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Worship Rig.exe"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "Your songs, backups, recordings and samples stay on this PC."
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

!macro CLOSED un
Function ${un}WaitClosed
  again:
  FindWindow $0 "WorshipRigWindow" ""
  StrCmp $0 0 done
  IfSilent stop
  MessageBox MB_RETRYCANCEL|MB_ICONINFORMATION "Worship Rig is open. Close it, then press Retry." IDRETRY again
  stop:
  SetErrorLevel 2
  Quit
  done:
FunctionEnd
!macroend
!insertmacro CLOSED ""
!insertmacro CLOSED "un."

Section
  Call WaitClosed
  ; what an older version left: only our own folders
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\docs"
  RMDir /r "$INSTDIR\Licenses"
  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Worship Rig.lnk" "$INSTDIR\Worship Rig.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "Worship Rig (alpha)"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "Publisher" "Ryan Ye"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Worship Rig.exe"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "URLInfoAbout" "https://github.com/ryanmye/worship-rig"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegDWORD HKCU "${KEY}" "EstimatedSize" $0
SectionEnd

Section "Uninstall"
  Call un.WaitClosed
  Delete "$SMPROGRAMS\Worship Rig.lnk"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\docs"
  RMDir /r "$INSTDIR\Licenses"
  Delete "$INSTDIR\Worship Rig.exe"
  Delete "$INSTDIR\Read me first.txt"
  Delete "$INSTDIR\rig-win-probe.exe"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${KEY}"
SectionEnd
