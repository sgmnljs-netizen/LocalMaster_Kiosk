import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

import path from 'path'
import fs from 'fs'

function resolveAppVersion(): string {
  const candidates = [path.resolve(__dirname, '../VERSION')]
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const val = fs.readFileSync(p, 'utf-8').trim().replace(/^v/i, '')
        if (val) return val
      }
    } catch {
      // ignore read failure and fall through to package.json
    }
  }
  try {
    const pkgPath = path.resolve(__dirname, './package.json')
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'))
      const pkgVer = typeof pkg?.version === 'string' ? pkg.version.trim().replace(/^v/i, '') : ''
      if (pkgVer) return pkgVer
    }
  } catch {
    // ignore parse failure and fall through to default
  }
  return '1.0.0'
}
const appVersion = resolveAppVersion()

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
