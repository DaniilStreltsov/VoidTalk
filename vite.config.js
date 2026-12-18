import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// ── Fixes for two bugs inside @zegocloud/zego-uikit-prebuilt (2.17.x) ──────
// 1. destroy() clears its telemetry tracer and *then* unmounts its UI, whose
//    unmount code still uses the tracer -> "this.tracer is null" on every hang-up.
//    Make createSpan a no-op once the tracer is gone.
// 2. useAudioOut() calls setSinkId() without a catch; Firefox rejects unknown
//    speaker ids -> "Uncaught DOMException: The object can not be found here".
//    Ignore the failure (audio keeps playing on the default speaker).
// If a Zego update changes this code, the build warns instead of failing.
const ZEGO_PATCHES = [
  [
    'static createSpan(e,t){return this.tracer.createSpan(0,e,{kind:2,attributes:t})}',
    'static createSpan(e,t){return this.tracer?this.tracer.createSpan(0,e,{kind:2,attributes:t}):{end(){}}}',
  ],
  ['[4,i.call(this.Zu,e)]', '[4,i.call(this.Zu,e).catch(function(){})]'],
]
const isZego = (id) => /zego-uikit-prebuilt[\\/]zego-uikit-prebuilt\.js$/.test(id)
function patchZego(code, warn) {
  for (const [from, to] of ZEGO_PATCHES) {
    if (code.includes(from)) code = code.replace(from, to)
    else warn(`[zego-patch] pattern not found, skipped: ${from.slice(0, 50)}...`)
  }
  return code
}
function zegoFixes() {
  return {
    name: 'zego-fixes',
    enforce: 'pre',
    transform(code, id) {
      if (isZego(id)) return { code: patchZego(code, (m) => this.warn(m)), map: null }
    },
  }
}
// Same fix for the dev server, which pre-bundles dependencies with esbuild.
const zegoFixesEsbuild = {
  name: 'zego-fixes',
  setup(build) {
    build.onLoad({ filter: /zego-uikit-prebuilt[\\/]zego-uikit-prebuilt\.js$/ }, async (args) => {
      const fs = await import('fs')
      return { contents: patchZego(fs.readFileSync(args.path, 'utf8'), console.warn), loader: 'js' }
    })
  },
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    zegoFixes(),
    tailwindcss(),
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.ico', 'apple-touch-icon.png', 'mask-icon.svg'],
      manifest: {
        name: 'VoidTalk',
        short_name: 'VoidTalk',
        description: 'Secure messenger for the modern void.',
        theme_color: '#09090b',
        background_color: '#09090b',
        display: 'standalone',
        orientation: 'portrait',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png'
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable'
          }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webp}'],
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024, // 10 MB overrides the 2MB default limitation
        navigateFallbackDenylist: [/^\/__/, /^\/api\//]
      }
    })
  ],
  // In development, forward /api to the local C++ backend (docker run -p 8080:8080 ...).
  // In production Firebase Hosting does this (firebase.json "rewrites").
  server: {
    proxy: {
      '/api': 'http://localhost:8080',
    },
  },
  optimizeDeps: {
    esbuildOptions: { plugins: [zegoFixesEsbuild] },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'zego-uikit': ['@zegocloud/zego-uikit-prebuilt'],
          'react-vendor': ['react', 'react-dom']
        }
      }
    }
  }
})
