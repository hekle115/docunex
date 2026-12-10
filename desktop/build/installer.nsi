; Instalador de la edición personal para Windows.
; Lo compila scripts/build.mjs con makensis; no necesita Windows ni Wine.
; Se instala para el usuario actual (sin permisos de administrador). Los documentos y la base de datos
; no se tocan al desinstalar: están en la carpeta de datos del usuario y en Documentos.

Unicode true
ManifestDPIAware true
SetCompressor /SOLID lzma
SetCompressorDictSize 64

!ifndef APP_DIR
  !error "Falta /DAPP_DIR=<carpeta win-unpacked>"
!endif
!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "DocuOrd-Setup-${VERSION}.exe"
!endif
!ifndef PRODUCT
  !define PRODUCT "DocuOrd"
!endif
!define EXE "${PRODUCT}.exe"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT}"

Name "${PRODUCT}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\${PRODUCT}"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"
RequestExecutionLevel user
BrandingText "${PRODUCT} ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=3082 "ProductName" "${PRODUCT}"
VIAddVersionKey /LANG=3082 "FileDescription" "Instalador de ${PRODUCT}"
VIAddVersionKey /LANG=3082 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=3082 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=3082 "LegalCopyright" "${PRODUCT}"

!include "MUI2.nsh"
!include "LogicLib.nsh"

!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Instalar ${PRODUCT}"
!define MUI_WELCOMEPAGE_TEXT "${PRODUCT} guarda, lee y archiva tus documentos en este equipo, incluidos los PDF escaneados que la copiadora deja en una carpeta.$\r$\n$\r$\nNo necesita Internet ni cuenta: todo se queda en este PC.$\r$\n$\r$\nPulsa Siguiente para continuar."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Abrir ${PRODUCT} ahora"
!define MUI_FINISHPAGE_TEXT "${PRODUCT} se ha instalado.$\r$\n$\r$\nLa carpeta para la copiadora se crea en Documentos\${PRODUCT}\Entrada al abrirlo por primera vez."

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "Spanish"

; Cierra el programa si está abierto (también vive en la bandeja del sistema).
!macro CloseApp
  nsExec::Exec 'taskkill /IM "${EXE}" /T'
  Sleep 1500
  nsExec::Exec 'taskkill /IM "${EXE}" /T /F'
  Sleep 500
!macroend

Section "${PRODUCT}" SecMain
  SectionIn RO
  !insertmacro CloseApp
  SetOutPath "$INSTDIR"
  ; Una versión anterior puede dejar archivos que ya no existen: se reemplaza el programa entero.
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  File /r "${APP_DIR}\*.*"
  File "/oname=$INSTDIR\icon.ico" "icon.ico"

  CreateDirectory "$SMPROGRAMS"
  CreateShortCut "$SMPROGRAMS\${PRODUCT}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\icon.ico" 0
  CreateShortCut "$DESKTOP\${PRODUCT}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\icon.ico" 0

  ; Antes se llamaba Docunex: se quita el programa antiguo para que no vigilen los dos la misma carpeta.
  ; Sus datos no se tocan: DocuOrd los sigue usando donde están.
  nsExec::Exec 'taskkill /IM "Docunex.exe" /T /F'
  Sleep 500
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Docunex" "InstallLocation"
  ${If} $0 != ""
  ${AndIf} $0 != "$INSTDIR"
    RMDir /r "$0"
  ${EndIf}
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Docunex"
  Delete "$SMPROGRAMS\Docunex.lnk"
  Delete "$DESKTOP\Docunex.lnk"
  ; Si Docunex arrancaba con Windows, DocuOrd también (si no, la carpeta caliente dejaría de funcionar tras reiniciar).
  ReadRegStr $1 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "es.docunex.personal"
  ${If} $1 != ""
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "es.docuord.personal" '"$INSTDIR\${EXE}" --oculto'
  ${EndIf}
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Docunex"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "es.docunex.personal"

  WriteUninstaller "$INSTDIR\Desinstalar ${PRODUCT}.exe"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${PRODUCT}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Desinstalar ${PRODUCT}.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\Desinstalar ${PRODUCT}.exe" /S'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  !insertmacro CloseApp
  Delete "$SMPROGRAMS\${PRODUCT}.lnk"
  Delete "$DESKTOP\${PRODUCT}.lnk"
  ; Quita el arranque automático con Windows, si se activó.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCT}"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "es.docuord.personal"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINST_KEY}"
  ${IfNot} ${Silent}
    MessageBox MB_ICONINFORMATION "${PRODUCT} se ha desinstalado.$\r$\n$\r$\nTus documentos, la base de datos y las copias de seguridad NO se han borrado: siguen en Documentos\${PRODUCT} y en $APPDATA\${PRODUCT}. Si vuelves a instalarlo, aparecerán como estaban."
  ${EndIf}
SectionEnd
