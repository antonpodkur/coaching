import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

import { landing } from './landing/plugin.ts'
import { serviceWorker } from './sw/plugin.ts'
import { telegramScript } from './telegram/plugin.ts'

// The phone reaches the backend through the same address: /api/* → :8080/*.
const apiProxy = {
  '/api': {
    target: 'http://localhost:8080',
    rewrite: (path: string) => path.replace(/^\/api/, ''),
  },
}

// Data the phone kept is only read back by an app built for the same API
// shapes (src/shared/keptData.ts).
const apiVersion = createHash('sha256')
  .update(readFileSync(new URL('./src/api/schema.ts', import.meta.url)))
  .digest('hex')
  .slice(0, 12)

export default defineConfig({
  plugins: [react(), telegramScript(), landing(), serviceWorker()],
  define: { __API_VERSION__: JSON.stringify(apiVersion) },
  server: {
    port: 5173,
    // Telegram only opens Mini Apps over HTTPS, so development goes through a
    // cloudflared quick tunnel (see README).
    allowedHosts: ['.trycloudflare.com'],
    proxy: apiProxy,
  },
  // `pnpm build && pnpm preview` runs the built app with its service worker,
  // which development leaves out.
  preview: { proxy: apiProxy },
})
