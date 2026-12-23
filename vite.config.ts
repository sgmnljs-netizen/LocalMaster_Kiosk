import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

import path from 'path'
import fs from 'fs'

const rootVersionPath = path.resolve(__dirname, '../VERSION')
const appVersion = fs.existsSync(rootVersionPath)
  ? fs.readFileSync(rootVersionPath, 'utf-8').trim()
  : '1.0.0'

// https://vitejs.dev/config/
export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(`v${appVersion}`),
  },
  plugins: [react()],
  server: {
    port: Number(process.env.VITE_PORT || 5189), // 리뉴얼 격리 worktree 전용 포트 (운영 5179 분리)
    host: true
  }
})
