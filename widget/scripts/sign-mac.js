'use strict';

// Without a paid Apple certificate the app still needs a complete signature: with a broken one macOS calls it "damaged"
// and offers no way to open it. This gives it a local ("ad hoc") one, so "Open Anyway" works.
const { execFileSync } = require('child_process');
const path = require('path');

module.exports = async ({ electronPlatformName, appOutDir, packager }) => {
  if (electronPlatformName !== 'darwin') return;
  const app = path.join(appOutDir, `${packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
};
