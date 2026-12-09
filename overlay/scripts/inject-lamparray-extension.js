const fs = require('fs');

module.exports = async function injectLampArrayExtension(manifestPath) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');
  const namespace = 'http://schemas.microsoft.com/appx/manifest/uap/windows10/3';
  if (!/xmlns:uap3\s*=/.test(manifest)) {
    manifest = manifest.replace(/<Package\b/, '<Package xmlns:uap3="' + namespace + '"');
  }
  if (!/<Application\b[\s\S]*?<\/Application>/.test(manifest)) {
    throw new Error('Could not find the AppX Application element to register LampArray ambient lighting.');
  }

  const extension = [
    '<uap3:Extension Category="windows.appExtension">',
    '  <uap3:AppExtension Name="com.microsoft.windows.lighting" Id="NowPlayingOverlay" PublicFolder="app/public" DisplayName="NowPlayingOverlay" />',
    '</uap3:Extension>'
  ].join('\n');

  manifest = manifest.replace(/<Application\b[\s\S]*?<\/Application>/, application => {
    if (application.includes('com.microsoft.windows.lighting')) return application;
    if (/<Extensions\b[^>]*>[\s\S]*?<\/Extensions>/.test(application)) {
      return application.replace(/<\/Extensions>/, extension + '\n</Extensions>');
    }
    return application.replace(/<\/Application>/, '<Extensions>\n' + extension + '\n</Extensions>\n</Application>');
  });

  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('[LampArray] Registered com.microsoft.windows.lighting AppExtension in AppX manifest.');
};
