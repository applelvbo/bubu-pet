; 卜卜桌宠 · Windows 安装包（NSIS，按用户安装，不需要管理员）
; 由 tools/pack-win.command 调用：
;   makensis -DVER=0.3.26 -DAPPNAME=BubuPet -DTITLE=我的卜卜 -DSRC=<win-unpacked> -DOUT=<setup.exe> -DICON=<icon.ico> installer.nsi
;
; 设计取舍：
;   - 装到 %LOCALAPPDATA%\Programs\BubuPet，不需要 UAC，卸载也干净
;     目录名和 exe 名保持 ASCII 的 BubuPet：0.3.25 及更早的自动更新里写死了
;     「装完 start <老路径>」，改名会让老版本升级后拉不起新版；对外显示的名字
;     靠 TITLE（我的卜卜）和 exe 里的版本信息（FileDescription）解决
;   - /S 静默：不弹页面，装完由安装器自己把新版拉起来（以前交给 cmd，中文路径下会翻车）
;   - 交互安装：完成页给「运行卜卜」勾选
;   - 桌面/开始菜单快捷方式的名字、图标都用「我的卜卜」+ icon.ico
;   - 卸载不删 %APPDATA%\卜卜（位置/开关/天气缓存留着）
;   - $INSTDIR\install.log 记下每次装了什么、taskkill/拷贝成不成，排查"装完还是老版本"

Unicode true
ManifestDPIAware true

!ifndef VER
  !define VER "0.0.0"
!endif
!ifndef APPNAME
  !define APPNAME "BubuPet"
!endif
!ifndef TITLE
  !define TITLE "我的卜卜"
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

Name "${TITLE}"
OutFile "${OUT}"
Icon "${ICON}"
InstallDir "$LOCALAPPDATA\Programs\${APPNAME}"
InstallDirRegKey HKCU "Software\BubuPet" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetOverwrite on
XPStyle on

VIProductVersion "${VER}.0"
VIAddVersionKey "ProductName" "${TITLE}"
VIAddVersionKey "FileDescription" "${TITLE} 安装程序"
VIAddVersionKey "FileVersion" "${VER}"
VIAddVersionKey "ProductVersion" "${VER}"
VIAddVersionKey "LegalCopyright" "仅个人使用，角色形象版权归五月天 / 相信音乐所有"

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"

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

Var IsSilent

Section "卜卜" SecMain
  SetDetailsPrint none
  CreateDirectory "$INSTDIR"

  ; ---------- 日志（只在静默更新时写，交互安装不打扰）----------
  ${If} ${Silent}
    StrCpy $IsSilent "1"
  ${Else}
    StrCpy $IsSilent "0"
  ${EndIf}
  FileOpen $8 "$INSTDIR\install.log" a
  FileSeek $8 0 END
  FileWrite $8 "==== ${VER} 静默=$IsSilent $\r$\n"
  FileWrite $8 "目录 $INSTDIR $\r$\n"

  ; ---------- 先把正在跑的那只关掉，否则 exe/dll 被占用，File 会静默失败 ----------
  ; 静默更新时主程序是「自己退」的，多给 1.2 秒让它把状态写完，别一上来就 /F
  ${If} $IsSilent == "1"
    Sleep 1200
  ${EndIf}
  ; taskkill 返回 0 = 杀到了；128 = 本来就没这个进程；两个都算正常
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM "${APPNAME}.exe"'
  Pop $0
  FileWrite $8 "taskkill(1) = $0 $\r$\n"
  Sleep 600
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM "${APPNAME}.exe"'
  Pop $0
  FileWrite $8 "taskkill(2) = $0 $\r$\n"

  ; 显式删掉旧 exe：Delete 失败不会中断安装，但下面 IfFileExists 能看出到底换没换
  Delete "$INSTDIR\${APPNAME}.exe"

  SetOutPath "$INSTDIR"
  File /r "${SRC}\*.*"

  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; ---------- 换没换成，写清楚 ----------
  ${If} ${FileExists} "$INSTDIR\${APPNAME}.exe"
    ${GetSize} "$INSTDIR\${APPNAME}.exe" "/S=0K" $1 $2 $3
    FileWrite $8 "exe 就位，$1 KB $\r$\n"
  ${Else}
    FileWrite $8 "!! exe 没写进去（多半是被占用）$\r$\n"
  ${EndIf}

  ; ---------- 快捷方式：名字和图标都用「我的卜卜」 ----------
  CreateShortCut "$DESKTOP\${TITLE}.lnk" "$INSTDIR\${APPNAME}.exe" "" "$INSTDIR\icon.ico" 0
  CreateDirectory "$SMPROGRAMS\${TITLE}"
  CreateShortCut "$SMPROGRAMS\${TITLE}\${TITLE}.lnk" "$INSTDIR\${APPNAME}.exe" "" "$INSTDIR\icon.ico" 0
  CreateShortCut "$SMPROGRAMS\${TITLE}\卸载 卜卜.lnk" "$INSTDIR\uninstall.exe"
  ; 老版本桌面/开始菜单里叫「卜卜」，留着会跟新的并排两个，删掉
  Delete "$DESKTOP\卜卜.lnk"
  Delete "$SMPROGRAMS\卜卜\卜卜.lnk"
  Delete "$SMPROGRAMS\卜卜\卸载 卜卜.lnk"
  RMDir "$SMPROGRAMS\卜卜"

  WriteRegStr HKCU "Software\BubuPet" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "DisplayName" "${TITLE}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "DisplayVersion" "${VER}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "Publisher" "吕博（个人使用）"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "NoRepair" 1

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet" "EstimatedSize" "$0"

  FileClose $8

  ; ---------- 静默更新：装完自己把新版拉起来 ----------
  ; 以前这一步在 cmd 里用 start 干（setup.exe /S && ping && start app），
  ; 那条命令行首尾被 cmd /c 的解析规则各啃掉一个引号，安装器压根没起来。
  ; 用户看到的就是「提示装好了 → 卜卜不见了 → 桌面还是老版本」。
  ${If} $IsSilent == "1"
    Exec '"$INSTDIR\${APPNAME}.exe"'
  ${EndIf}
SectionEnd

Section "Uninstall"
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM "${APPNAME}.exe"'
  Pop $0
  Sleep 400

  Delete "$DESKTOP\${TITLE}.lnk"
  Delete "$SMPROGRAMS\${TITLE}\${TITLE}.lnk"
  Delete "$SMPROGRAMS\${TITLE}\卸载 卜卜.lnk"
  RMDir "$SMPROGRAMS\${TITLE}"

  RMDir /r "$INSTDIR"

  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BubuPet"
  DeleteRegKey HKCU "Software\BubuPet"
SectionEnd
