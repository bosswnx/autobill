import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@autobill/shared': path.resolve(import.meta.dirname, '../../packages/shared/src/index.ts'),
    },
  },
  build: {
    rolldownOptions: {
      output: {
        // Keep the libraries that change infrequently cached across Web releases.
        codeSplitting: {
          groups: [
            { name: 'react-runtime', test: /node_modules\/(react|react-dom|scheduler)\// },
            { name: 'storage', test: /node_modules\/dexie\// },
          ],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
})
