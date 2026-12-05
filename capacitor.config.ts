import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.acedeck.tablet',
  appName: 'AceDeck',
  webDir: 'dist',
  server: {
    // Use http://localhost inside Android WebView so cleartext IPTV/HLS streams and
    // local Ace Stream Engine (http://127.0.0.1:6878) are never blocked as mixed content.
    androidScheme: 'http',
    cleartext: true,
  },
  plugins: {
    // Keep global fetch/XHR unpatched so hls.js runs at native speed;
    // nativeFetch.ts and capacitorHlsLoader.ts invoke CapacitorHttp.request() explicitly.
    CapacitorHttp: {
      enabled: false,
    },
  },
};

export default config;
