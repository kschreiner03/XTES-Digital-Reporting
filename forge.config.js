const fs = require('fs');
const isNisis = process.env.NISIS_BUILD === 'true';
const isBeta = process.env.BETA_BUILD === 'true'; // npm run package:beta — portable test build
const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';
const hasIogcBundle = fs.existsSync('IogcPdfGeneratorNode.bundle.js');

// Electron Forge resolves icon extension automatically per platform:
//   Windows → .ico, macOS → .icns, Linux → .png
// Pass the path without extension so Forge picks the right one.
const ICON_BASE = 'assets/icon';

module.exports = {
  packagerConfig: {
    asar: true,
    name: isNisis ? 'NISIS Digital Reporting' : isBeta ? 'X-TES Digital Reporting (BETA)' : 'X-TES Digital Reporting',
    icon: ICON_BASE,
    executableName: isNisis ? 'NISIS Digital Reporting' : isBeta ? 'X-TES Digital Reporting (BETA)' : 'X-TES Digital Reporting',
    extraResource: [
      'assets',
      ...(hasIogcBundle ? ['IogcPdfGeneratorNode.bundle.js'] : []),
    ],
    ...(isMac && {
      osxSign: {},
      osxNotarize: {
        tool: 'notarytool',
        appleId: process.env.APPLE_ID,
        appleIdPassword: process.env.APPLE_APP_SPECIFIC_PASSWORD,
        teamId: process.env.APPLE_TEAM_ID,
      },
      darwinDarkModeSupport: true,
    }),
    fileAssociations: [
      {
        ext: 'spdfr',
        name: 'SaskPower DFR Project',
        icon: 'assets/SASKPOWERICON',
      },
      {
        ext: 'dfr',
        name: 'X-TES DFR Project',
        icon: 'assets/XTERRAICON',
      },
      {
        ext: 'plog',
        name: 'X-TES Photo Log',
        icon: 'assets/PHOTOLOGICON',
      },
      {
        ext: 'clog',
        name: 'X-TES Combine Logs',
        icon: 'assets/COMBINEDLOGICON',
      }
    ]
  },
  rebuildConfig: {},
  makers: isNisis
    ? [
        {
          name: '@electron-addons/electron-forge-maker-nsis',
          config: {
            icon: 'assets/icon.ico',
            createDesktopShortcut: true,
            createStartMenuShortcut: true,
          },
        },
      ]
    : isMac
    ? [
        {
          name: '@electron-forge/maker-dmg',
          config: {
            icon: 'assets/icon.icns',
            format: 'ULFO',
          },
        },
        {
          name: '@electron-forge/maker-zip',
          platforms: ['darwin'],
        },
      ]
    : [
        {
          name: '@electron-forge/maker-squirrel',
          config: {
            name: 'x-tec-digital-reporting-web',
            exe: 'X-TES Digital Reporting.exe',
            setupIcon: 'assets/icon.ico',
            loadingGif: 'assets/install-loading.gif',
            createDesktopShortcut: true,
          },
        },
      ],
  hooks: {
    postPackage: async (_forgeConfig, options) => {
      if (process.platform !== 'darwin') return;
      const { execFileSync } = require('child_process');
      const appPath = require('path').join(options.outputPaths[0], 'X-TES Digital Reporting.app');
      try {
        execFileSync('xcrun', ['stapler', 'staple', appPath]);
        console.log(`Stapled app: ${appPath}`);
      } catch (e) {
        console.warn('App staple failed:', e.message);
      }
    },
    postMake: async (_forgeConfig, makeResults) => {
      if (process.platform !== 'darwin') return makeResults;
      const { execFileSync } = require('child_process');
      for (const result of makeResults) {
        for (const artifact of result.artifacts) {
          if (!artifact.endsWith('.dmg')) continue;
          try {
            console.log(`Notarizing DMG: ${artifact}`);
            execFileSync('xcrun', [
              'notarytool', 'submit', artifact,
              '--apple-id', process.env.APPLE_ID,
              '--password', process.env.APPLE_APP_SPECIFIC_PASSWORD,
              '--team-id', process.env.APPLE_TEAM_ID,
              '--wait',
            ], { stdio: 'inherit' });
            execFileSync('xcrun', ['stapler', 'staple', artifact]);
            console.log(`Stapled DMG: ${artifact}`);
          } catch (e) {
            console.warn(`DMG notarize/staple failed: ${e.message}`);
          }
        }
      }
      return makeResults;
    },
  },
  publishers: [
    {
      name: '@electron-forge/publisher-electron-release-server',
      config: {
        baseUrl: 'https://update.electronjs.org',
        repo: 'kschreiner03/XTES-Digital-Reporting'
      }
    }
  ],
  plugins: [
    {
      name: '@electron-forge/plugin-vite',
      config: {
        // `build` specifies the Vite build configurations for your main process and preload scripts.
        build: [
          {
            // The entry point for your main process.
            entry: 'main.js',
            config: 'vite.main.config.ts',
          },
          {
            entry: 'preload.js',
            config: 'vite.preload.config.ts',
          },
          {
            entry: 'help-preload.js',
            config: 'vite.preload.config.ts',
          },
        ],
        // `renderer` specifies the Vite dev server configurations for renderer processes.
        renderer: [
          {
            name: 'main_window',
            config: 'vite.config.ts',
          },
        ],
      },
    },
  ],
};