import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// base './' so the production build loads over file:// inside Electron.
export default defineConfig({
  base: './',
  plugins: [react()],
})
