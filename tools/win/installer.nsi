; 卜卜桌宠 · Windows 安装包（NSIS，按用户安装，不需要管理员）
; 由 tools/pack-win.command 调用：
;   makensis -DVER=0.3.24 -DAPPNAME=BubuPet -DSRC=<win-unpacked> -DOUT=<setup.exe> -DICON=<icon.ico> installer.nsi
;
; 设计取舍：
;   - 装到 %LOCALAPPDATA%\Programs\BubuPet，不需要 UAC，卸载也干净
;   - /S 静默：不弹页面、装完不自动启动（自动更新由 App 自己负责重启）
;   - 交互安装：完成页给「运行卜卜」勾选
;   - 卸载不删 %APPDATA%\卜卜（位置/开关/天气缓存留着）

Unicode true
ManifestDPIAware true

!ifndef VER
  !define VER "0.0.0"
!endif
!ifndef APPNAME
  !define APPNAME "BubuPet"
!endif
!ifndef SRC
  !error "需要 -DSRC=<win-unpacked 目录>"
!endif
!ifndef OUT
  !error "需要 -DOUT=<输出 exe>"
!endif
!ifndef ICON
  !define ICON "build\icon.ico"
!endif

Name "卜卜桌宠"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\${APPNAME}"
InstallDirRegKey HKCU "Software\BubuPet" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
XPStyle on

VIProductVersion "${VER}.0"
VIAddVersionKey "ProductName" "卜卜桌宠"
VIAddVersionKey "FileDescription" "卜卜桌宠 安装程序"
VIAddVersionKey "FileVersion" "${VER}"
VIAddVersionKey "ProductVersion" "${VER}"
VIAddVersionKey "LegalCopyright" "仅个人使用，角色形象版权归五月天 / 相信音乐所有"

!include "MUI2.nsh"
!include "FileFunc.nsh"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APPNAME}.exe"
!define MUI_FINISHPAGE_RUN_TEXT "运行卜卜"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"

Section "卜卜" SecMain
  ; 覆盖安装时先把正在跑的那只关掉，否则 exe 被占用拷不进去
  nsExec::Exec 'taskkill /IM "${APPNAME}.exe" /F'
  Pop $0

  SetOutPath "$INSTDIR"
  File /r "${SRC}\*.*"

  WriteUninstaller "$INSTDIR\uninstall.exe"

  CreateShortCut "$DESKTOP\卜卜.lnk" "$INSTDIR\${APPNAME}.exe" "" "$INSTDIR\${APPNAME}.exe" 0
  CreateDirectory "$SMPROGRAMS\卜卜"
  CreateShortCut "$SMPROGRAMS\卜卜\卜卜.lnk" "$INSTDIR\${APPNAME}.exe" "" "$INSTDIR\${APPNAME}.exe" 0
  CreateShortCut "$SMPROGRAMS\卜卜\卸载 卜卜.lnk" "$INSTDIR\uninstall.exe"

  WriteRegStr HKCU "Software\BubuPet" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "DisplayName" "卜卜桌宠"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "DisplayVersion" "${VER}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "DisplayIcon" "$INSTDIR\${APPNAME}.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "Publisher" "吕博（个人使用）"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "NoRepair" 1

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "EstimatedSize" "$0"
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /IM "${APPNAME}.exe" /F'
  Pop $0

  Delete "$DESKTOP\卜卜.lnk"
  Delete "$SMPROGRAMS\卜卜\卜卜.lnk"
  Delete "$SMPROGRAMS\卜卜\卸载 卜卜.lnk"
  RMDir "$SMPROGRAMS\卜卜"

  RMDir /r "$INSTDIR"

  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet"
  DeleteRegKey HKCU "Software\BubuPet"
SectionEnd
