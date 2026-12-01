// Serveur Motivator (AntiScroll), conteneurisé et servi derrière le reverse proxy
// sous qr.ant3ch.dev/motivation.
//
//  - Le téléphone se connecte en WebSocket sur  wss://qr.ant3ch.dev/motivation/device
//  - Le panel React est servi sur               https://qr.ant3ch.dev/motivation
//  - Le panel envoie ses ordres sur             .../motivation/api/...
//    et le serveur les relaie au téléphone par le socket.
//
// Le serveur tolère que le reverse proxy retire ou non le préfixe /motivation :
// il le retire lui-même s'il est encore présent.
//
// Variables d'environnement :
//   PORT        port d'écoute (8080 par défaut ; le reverse proxy fait le HTTPS devant)
//   HOST        adresse d'écoute (0.0.0.0 par défaut, pour le conteneur)
//   BASE_PATH   préfixe public (par défaut /motivation)

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'

const PORT = Number(process.env.PORT) || 8080
const HOST = process.env.HOST || '0.0.0.0'
const BASE_PATH = (process.env.BASE_PATH || '/motivation').replace(/\/$/, '')
const HERE = path.dirname(fileURLToPath(import.meta.url))
const STATIC_DIR = path.join(HERE, 'public')
const MAX_IMAGE = 30 * 1024 * 1024
const REQUEST_TIMEOUT = 20_000

let device = null // WebSocket du téléphone
let deviceStatus = null // dernières infos envoyées par le téléphone
let deviceSince = 0
const pending = new Map() // id -> { resolve, reject, timer }
let nextId = 1

const log = (...a) => console.log(new Date().toISOString(), ...a)

/** Retire le préfixe /motivation si le reverse proxy ne l'a pas déjà fait. */
function strip(pathname) {
  if (pathname === BASE_PATH) return '/'
  if (pathname.startsWith(BASE_PATH + '/')) return pathname.slice(BASE_PATH.length)
  return pathname
}

// ---------- Socket du téléphone ----------

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_IMAGE + 1024 })

wss.on('connection', (ws, req) => {
  if (device) {
    log("Nouveau téléphone connecté, fermeture de l'ancienne connexion")
    device.terminate()
  }
  device = ws
  deviceSince = Date.now()
  ws.isAlive = true
  log(`Téléphone connecté depuis ${req.socket.remoteAddress}`)

  ws.on('pong', () => (ws.isAlive = true))

  ws.on('message', (data, isBinary) => {
    if (isBinary) return
    let msg
    try {
      msg = JSON.parse(data.toString())
    } catch {
      return
    }
    if (msg.type === 'hello' || msg.type === 'status') {
      const { type, ...rest } = msg
      deviceStatus = { ...rest, updatedAt: Date.now() }
      if (type === 'hello') log(`${rest.device ?? 'téléphone'} prêt`)
    } else if (msg.type === 'reply') {
      const p = pending.get(msg.id)
      if (!p) return
      pending.delete(msg.id)
      clearTimeout(p.timer)
      msg.ok ? p.resolve(msg.data ?? {}) : p.reject(new Error(msg.error || 'Erreur côté téléphone'))
    }
  })

  ws.on('close', () => {
    if (device === ws) {
      device = null
      log('Téléphone déconnecté')
      for (const [id, p] of pending) {
        clearTimeout(p.timer)
        p.reject(new Error('Téléphone déconnecté'))
        pending.delete(id)
      }
    }
  })
  ws.on('error', (e) => log('Erreur socket :', e.message))
})

// Ping toutes les 20 s pour détecter les connexions mortes
setInterval(() => {
  if (!device) return
  if (!device.isAlive) return device.terminate()
  device.isAlive = false
  device.ping()
}, 20_000)

/** Envoie un ordre au téléphone et attend sa réponse. */
function ask(cmd, binary) {
  return new Promise((resolve, reject) => {
    if (!device || device.readyState !== device.OPEN) return reject(new Error('Téléphone non connecté'))
    const id = String(nextId++)
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error('Le téléphone ne répond pas'))
    }, REQUEST_TIMEOUT)
    pending.set(id, { resolve, reject, timer })
    device.send(JSON.stringify({ ...cmd, id }))
    if (binary) device.send(binary, { binary: true })
  })
}

// ---------- HTTP (API du panel + fichiers statiques) ----------

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        reject(new Error('Fichier trop gros'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(obj))
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
}

function serveStatic(pathname, res) {
  let file = path.normalize(path.join(STATIC_DIR, pathname))
  if (!file.startsWith(STATIC_DIR)) return send(res, 403, { error: 'Interdit' })
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(STATIC_DIR, 'index.html')
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' })
  fs.createReadStream(file).pipe(res)
}

async function api(req, res, pathname, url) {
  const route = `${req.method} ${pathname}`
  switch (route) {
    case 'GET /api/status':
      return send(res, 200, {
        connected: !!device,
        connectedSince: device ? deviceSince : null,
        ...(deviceStatus ?? {}),
      })

    case 'GET /api/messages':
      return send(res, 200, await ask({ type: 'getMessages' }))

    case 'PUT /api/messages': {
      const body = JSON.parse((await readBody(req, 1e6)).toString() || '{}')
      return send(res, 200, await ask({ type: 'setMessages', motivation: body.motivation }))
    }

    case 'POST /api/motivate': {
      const body = JSON.parse((await readBody(req, 1e5)).toString() || '{}')
      return send(res, 200, await ask({ type: 'motivate', text: body.text ?? null }))
    }

    case 'POST /api/wallpaper': {
      const target = url.searchParams.get('target') ?? 'both'
      if (!['home', 'lock', 'both'].includes(target)) return send(res, 400, { error: 'target = home | lock | both' })
      const image = await readBody(req, MAX_IMAGE)
      if (!image.length) return send(res, 400, { error: 'Image vide' })
      log(`Fond d'écran (${target}, ${(image.length / 1024).toFixed(0)} Ko) -> téléphone`)
      return send(res, 200, await ask({ type: 'wallpaper', target, size: image.length }, image))
    }

    default:
      return send(res, 404, { error: 'Route inconnue' })
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  const pathname = strip(url.pathname)
  if (pathname.startsWith('/api/')) {
    try {
      await api(req, res, pathname, url)
    } catch (e) {
      send(res, e.message === 'Téléphone non connecté' ? 503 : 500, { error: e.message })
    }
    return
  }
  serveStatic(pathname, res)
})

server.on('upgrade', (req, socket, head) => {
  if (strip(new URL(req.url, 'http://x').pathname) !== '/device') return socket.destroy()
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
})

server.listen(PORT, HOST, () => {
  log(`Serveur Motivator sur ${HOST}:${PORT} (préfixe public ${BASE_PATH})`)
})
