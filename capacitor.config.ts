const config = {
  appId: 'com.alexpressve.app',
  appName: 'AlExpressVE',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: true,
      backgroundColor: '#FBBF24',
    },
  },
} as const;

export default config;
