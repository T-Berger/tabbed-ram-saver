import { resolve } from 'node:path'
import { chromium, type BrowserContext } from '@playwright/test'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'wxt'

import product from './starter.config.json'

export default defineConfig({
  srcDir: 'src',
  imports: false,
  modules: ['@wxt-dev/module-react'],
  targetBrowsers: ['chrome'],
  manifestVersion: 3,
  manifest: {
    name: product.name,
    description: product.description,

    minimum_chrome_version: '140',
    permissions: ['storage', 'tabs', 'tabGroups', 'alarms'],
    action: { default_title: product.name },
  },
  vite: () => ({ plugins: [tailwindcss()] }),
  webExt: { disabled: process.env.npm_lifecycle_event === 'watch' },
  hooks: {
    'build:publicAssets'({ config }, files) {
      files.push({ absoluteSrc: resolve(config.root, 'LICENSE'), relativeDest: 'LICENSE.txt' })
    },
    'config:resolved'(wxt) {
      if (wxt.config.command !== 'serve') return
      const { outDir, webExt } = wxt.config
      let context: BrowserContext | undefined
      wxt.runner = {
        canOpen: async () => !webExt.config.disabled,
        async openBrowser() {
          if (webExt.config.disabled) return
          // An empty profile path gives each dev session a disposable profile.
          context = await chromium.launchPersistentContext('', {
            channel: 'chromium',
            headless: false,
            chromiumSandbox: true,
            args: ['--disable-extensions-except=' + outDir, '--load-extension=' + outDir],
          })
        },
        async closeBrowser() {
          await context?.close()
          context = undefined
        },
      }
    },
  },
})
