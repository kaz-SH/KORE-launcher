!macro customUnInstall
  ; Remove the user data directory (AppData/Roaming/kore-launcher)
  ; Targeting the exact folder name confirmed by user input and package.json 'name'

  ; $isUpdated is a variable provided by electron-builder during update uninstalls
  ${If} ${isUpdated}
    ; Do nothing for AppData during update, preserving modpacks and settings
  ${Else}
    RMDir /r "$AppData\kore-launcher"
    RMDir /r "$AppData\${PRODUCT_NAME}"
  ${EndIf}

  ; Also remove the installation directory to catch any leftover files
  RMDir /r "$INSTDIR"
!macroend
