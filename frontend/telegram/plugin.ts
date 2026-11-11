import { readFile } from 'node:fs/promises'

import type { Plugin } from 'vite'

/** Telegram's Mini App script, as `pnpm update:telegram` saves it. */
const SOURCE = new URL('../public/telegram-web-app.js', import.meta.url)
const NAME = 'telegram-web-app.js'

/**
 * Serves Telegram's script from `/assets/` under a name that changes with its
 * content, like the app's own files, so phones keep it for a year (_headers).
 * At `/telegram-web-app.js` a phone has to ask whether it changed every time
 * the app opens, and the page waits for the answer before anything runs.
 * Inside Telegram on an iPhone there is no service worker to answer instead.
 *
 * Development still serves the copy in `public/` as it is.
 */
export function telegramScript(): Plugin {
  return {
    name: 'telegram-script',
    apply: 'build',
    async buildStart() {
      this.emitFile({ type: 'asset', name: NAME, source: await readFile(SOURCE) })
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle }) {
        const script = `src="/${NAME}"`
        if (!html.includes(script)) return html
        const asset = Object.values(bundle ?? {}).find(
          (file) => file.type === 'asset' && file.names.includes(NAME),
        )
        if (!asset) throw new Error(`${NAME} was not emitted`)
        return html.replace(script, `src="/${asset.fileName}"`)
      },
    },
  }
}
