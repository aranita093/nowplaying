{
  "targets": [
    {
      "target_name": "lamp_array",
      "sources": [ "native/lamp_array.cc" ],
      "include_dirs": [ "<!@(node -p \"require('node-addon-api').include\")", "$(WindowsSdkDir)Include/$(WindowsSDKVersion)cppwinrt" ],
      "defines": [ "NAPI_VERSION=8", "WIN32_LEAN_AND_MEAN", "NOMINMAX" ],
      "dependencies": [ "<!(node -p \"require('node-addon-api').gyp\")" ],
      "msvs_settings": {
        "VCCLCompilerTool": {
          "ExceptionHandling": 1,
          "AdditionalOptions": [ "/std:c++17" ]
        },
        "VCLinkerTool": {
          "AdditionalDependencies": [ "windowsapp.lib" ]
        }
      }
    }
  ]
}