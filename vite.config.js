// Vite config: HTTPS is REQUIRED for WebXR on a phone (navigator.xr only
// exists in "secure contexts"). basicSsl() makes a self-signed certificate.
import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

export default defineConfig({
  plugins: [basicSsl()],
  server: {
    host: true,          // listen on your LAN IP so a phone can connect
    allowedHosts: true,  // allow ngrok / tunnel host names
  },
  build: { target: 'es2020' },
});
