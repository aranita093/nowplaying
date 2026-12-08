# LampArray / Dynamic Lighting experimental path

This branch keeps the normal NSIS and portable builds unchanged and adds a separate AppX test package.

## What changed

- The G203 is queried through the Windows.Devices.Lights.LampArray WinRT API.
- If Windows reports IsAvailable=true, NowPlaying sends the color to every LampArray index using SetColorForIndex.
- If LampArray is unavailable, the existing Dynamic Lighting registry writer remains the fallback.
- The AppX manifest registers the com.microsoft.windows.lighting AppExtension so Windows can list the package under Background light control.
- The AppX package has a distinct identity and can be installed alongside the current NSIS installation for testing.

## Current device observation

On the target machine (Windows build 22631), LampArray enumeration returned one device named G203 LIGHTSYNC with IsConnected=true, IsEnabled=true, LampCount=3, and IsAvailable=false. No LampArray color was sent during that probe.

## Build and install test

The workflow creates a temporary self-signed test certificate and a signed AppX artifact. Download both files from the workflow artifact. The certificate must be trusted by the current user before installing the package. Do not trust certificates from unknown sources.

After installation, open Settings > Personalization > Dynamic Lighting and look for NowPlayingOverlay under Background light control. Prioritize it for testing. The user must explicitly approve certificate trust and package installation; the workflow does not install anything on the user's PC.

AppX packages use Store/AppX update mechanisms rather than electron-updater. Keep the existing NSIS installer for normal updates.
