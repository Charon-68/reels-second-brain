import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// In `npm run dev` the app talks to the running brain.py through this proxy. The token is read
// from ~/.reels-brain/config.json on this Mac and never ends up in the built files.
function devToken(): string {
  try {
    return JSON.parse(readFileSync(join(homedir(), '.reels-brain', 'config.json'), 'utf8')).token ?? ''
  } catch {
    return ''
  }
}

export default defineConfig(({ command }) => {
  const token = command === 'serve' ? devToken() : ''
  return {
    base: '/',
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    define: { __DEV_TOKEN__: JSON.stringify(token) },
    server: {
      port: 5173,
      proxy: {
        '/api': { target: 'http://127.0.0.1:8765', changeOrigin: true },
        '/media': { target: 'http://127.0.0.1:8765', changeOrigin: true },
      },
    },
    build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1600, sourcemap: false },
  }
})
