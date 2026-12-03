!macro customInstall
  CreateShortCut "$SMPROGRAMS\Set up Recordly Tablet Pen.lnk" "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" '-NoProfile -ExecutionPolicy Bypass -NoExit -File "$INSTDIR\resources\tablet-ink\Setup-TabletPen.ps1"' "$INSTDIR\Recordly.exe" 0
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\Set up Recordly Tablet Pen.lnk"
  ${IfNot} ${isUpdated}
    Delete "$SMSTARTUP\Recordly Tablet Pen Auto-launch.lnk"
  ${EndIf}
!macroend
