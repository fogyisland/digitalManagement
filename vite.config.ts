import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

// Unified port: build output is served by backend at :8000
// Dev: vite proxies /api -> :8000
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src/client'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
      '/storage': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
    // The build has to run on a machine that has no memory to spare — the
    // deployment box is often a 1 GB VPS that also runs MySQL.
    //
    // `minify: 'esbuild'` is already Vite's default, and saying it makes
    // the choice visible rather than accidental: esbuild is a separate Go
    // process with its own footprint, while terser runs inside Node and
    // competes with the rest of the build for the same heap.
    minify: 'esbuild',
    rollupOptions: {
      output: {
        // A **function**, not an object.
        //
        // The object form — `{ 'antd-vendor': ['antd', '@ant-design/icons'] }`
        // — put React's runtime into the antd chunk while the react chunk
        // held something else: the build shipped React **twice**, in two
        // chunks, and the antd one carried React DOM with it. Measured:
        // the react chunk was 93 KB and the antd chunk was 1213 KB.
        //
        // The function form asks where the module *lives*, so the
        // react-family packages land together and everything else lands
        // with the library that owns it. Measured after the change: the
        // react chunk is 237 KB and the antd chunk is 1049 KB — the same
        // code, without the duplication.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (/node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/.test(id)) {
            return 'react-vendor'
          }
          if (/node_modules[\\/](antd|@ant-design[\\/]icons|@rc-component[\\/]|rc-[^\\/]+)[\\/]/.test(id)) {
            return 'antd-vendor'
          }
          return undefined
        },
      },
    },
    // The report is nice on a workstation and noise on a build box.
    reportCompressedSize: false,
  },
})
