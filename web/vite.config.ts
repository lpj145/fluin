import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue()],
  server: {
    // `cargo run` in ../backend listens here; the app falls back to browser storage without it.
    proxy: {
      '/api': process.env.FLUIN_API_URL ?? 'http://127.0.0.1:3000',
    },
  },
})
