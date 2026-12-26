import { App } from '@/App'
import { renderPage } from '@/lib/render'

renderPage(chrome.runtime.getManifest().name, <App />)
