import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'SyvStrm',
        short_name: 'SyvStrm',
        display: 'standalone',
        orientation: 'any',
        scope: '/',
        start_url: '/',
        background_color: '#0A0D16',
        theme_color: '#0A0D16',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      // generateSW (Workbox default) for now — swap to injectManifest with a
      // custom src/sw.ts later if we need bespoke caching for video segments.
      strategies: 'generateSW',
      workbox: {
        // Don't precache the on-demand player chunk (mpegts.js) — it's
        // already lazy-loaded; precaching it would undo the
        // cellular-friendly deferred load on first install.
        globIgnores: ['**/mpegts-*.js'],
      },
    }),
  ],
  server: {
    proxy: {
      '/api': 'http://localhost:8080',
      '/stream/': 'http://localhost:8080', // trailing slash: don't proxy the SPA's own /stream page,
    },
  },
})
