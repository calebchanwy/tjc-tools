import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, dialog, Menu, net, safeStorage, session, shell } from 'electron'
import { isBusy, startServer } from './app.mjs'
import { loadOAuthClient } from './oauth-client.mjs'
import { createSessionStore } from './session-store.mjs'

const root = dirname(fileURLToPath(import.meta.url))
const icon = join(root, 'assets', process.platform === 'darwin' ? 'tjcbird-mac.png' : 'tjcbird.png')
let window
let origin
let closingPrompt = false
let allowClose = false

async function chooseOAuthClient() {
  const result = await dialog.showOpenDialog(window, {
    title: 'Choose your Google OAuth desktop client',
    properties: ['openFile'],
    filters: [{ name: 'JSON files', extensions: ['json'] }]
  })
  return result.canceled ? null : result.filePaths[0]
}

function googleClient(reconfigure = false, options) {
  return loadOAuthClient(join(homedir(), '.tjc-tools'), chooseOAuthClient, reconfigure, options)
}

function openWindow() {
  window = new BrowserWindow({
    title: 'TJC Tools',
    width: 1100,
    height: 850,
    minWidth: 720,
    minHeight: 600,
    icon,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      session: session.fromPartition('scheduler')
    }
  })

  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault()
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    const target = new URL(url)
    if (target.origin === 'https://accounts.google.com' &&
        target.pathname === '/o/oauth2/v2/auth' && !target.username && !target.password) {
      shell.openExternal(url).catch(error => {
        dialog.showErrorBox('Unable to open Google sign-in', error.message)
      })
    }
    return { action: 'deny' }
  })
  window.on('close', event => {
    if (!isBusy() || allowClose) return
    event.preventDefault()
    if (closingPrompt) return
    closingPrompt = true
    dialog.showMessageBox(window, {
      type: 'warning',
      title: 'Scheduling is in progress',
      message: 'A scheduling operation is still running.',
      detail: 'Keep the app open until it finishes. If you quit now, check YouTube and review the plan before retrying; an interrupted request may have succeeded.',
      buttons: ['Keep open', 'Quit anyway'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    }).then(({ response }) => {
      closingPrompt = false
      if (response === 1) {
        allowClose = true
        app.quit()
      }
    }).catch(error => {
      closingPrompt = false
      dialog.showErrorBox('Unable to confirm quit', error.message)
    })
  })
  window.on('closed', () => { window = undefined })
  window.loadURL(origin).catch(error => {
    dialog.showErrorBox('Unable to open the scheduler', error.message)
    app.quit()
  })
}

app.setName('TJC Tools')
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!window) {
      if (app.isReady() && origin) openWindow()
      return
    }
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  })
  app.whenReady().then(async () => {
    const desktopKey = randomBytes(32).toString('hex')
    origin = await startServer({
      desktopKey,
      getOAuthClient: googleClient,
      openAuthUrl: url => shell.openExternal(url),
      networkFetch: (...args) => net.fetch(...args),
      sessionStore: createSessionStore(app.getPath('userData'), safeStorage)
    })
    const schedulerSession = session.fromPartition('scheduler')
    schedulerSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    schedulerSession.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (details, callback) => {
      callback({ requestHeaders: { ...details.requestHeaders, 'X-TJC-Desktop-Key': desktopKey } })
    })
    schedulerSession.on('will-download', (_event, item) => {
      item.setSaveDialogOptions({ title: 'Save event', defaultPath: join(app.getPath('documents'), item.getFilename()) })
    })
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' }
    ]))
    if (process.platform === 'darwin') app.dock.setIcon(icon)
    openWindow()
    app.on('activate', () => { if (!window) openWindow() })
  }).catch(error => {
    dialog.showErrorBox('Unable to start TJC Tools', error.message)
    app.quit()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
