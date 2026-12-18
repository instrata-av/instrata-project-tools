import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    // The Instrata phone app (Product Spec/wiki-notes-spec.md §9.6): /field, a launcher
    // for Field Notes, Directory and My Day. The service worker is registered from the
    // /field screens only (src/components/field/FieldShell.tsx), so desktop users who
    // never open /field don't get one. It precaches the built app so /field opens
    // with no signal; Supabase calls are never cached. nginx.conf serves sw.js and the
    // manifest no-cache so installed apps pick up new deploys.
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      includeAssets: ['apple-touch-icon-v2.png'],
      manifest: {
        name: 'Instrata Field',
        short_name: 'Instrata',
        description: 'Field Notes, the vendor Directory and My Day, on your phone.',
        start_url: '/field',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#22326E',
        theme_color: '#22326E',
        icons: [
          { src: '/field-icon-192-v2.png', sizes: '192x192', type: 'image/png' },
          { src: '/field-icon-512-v2.png', sizes: '512x512', type: 'image/png' },
          { src: '/field-icon-512-v2.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,ttf}'],
        globIgnores: ['**/hero*.png', 'process-doc.html'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/process-doc\.html/],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
      },
    }),
  ],
  resolve: {
    alias: {
      '@': '/src',
    },
  },
})
