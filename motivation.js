// Partie « motivation » (AntiScroll), montée dans le même process que redirect.js
// et servie sous le préfixe /motivation :
//
//   GET  /motivation/            → panel React (fichiers de ./public)
//   GET  /motivation/api/status  → état + dernières infos du téléphone
//   GET  /motivation/api/messages
//   PUT  /motivation/api/messages
//   POST /motivation/api/motivate
//   POST /motivation/api/wallpaper?target=home|lock|both  (corps = image brute)
//   WS   /motivation/device      → connexion permanente du téléphone
//
// Le préfixe est retiré ici ; si un reverse proxy l'a déjà retiré, on gère aussi
// les chemins nus (/api/..., /device).

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer } = require('ws');

const BASE_PATH = (process.env.BASE_PATH || '/motivation').replace(/\/$/, '');
const STATIC_DIR = path.join(__dirname, 'public');
const MAX_IMAGE = 30 * 1024 * 1024;
const REQUEST_TIMEOUT = 20_000;

let device = null; // WebSocket du téléphone
let deviceStatus = null; // dernières infos envoyées par le téléphone
let deviceSince = 0;
const pending = new Map(); // id -> { resolve, reject, timer }
let nextId = 1;

const log = (...a) => console.log(new Date().toISOString(), '[motivation]', ...a);

/** Retire le préfixe /motivation si le reverse proxy ne l'a pas déjà fait. */
function strip(pathname) {
  if (pathname === BASE_PATH) return '/';
  if (pathname.startsWith(BASE_PATH + '/')) return pathname.slice(BASE_PATH.length);
  return pathname;
}

// Strict sur le préfixe : seul /motivation(/...) est à nous, jamais la racine « / »
// (qui doit rester la redirection QR).
const isMotivation = (p) => p === BASE_PATH || p.startsWith(BASE_PATH + '/');

// ---------- Socket du téléphone ----------

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_IMAGE + 1024 });

wss.on('connection', (ws, req) => {
  if (device) {
    log("Nouveau téléphone connecté, fermeture de l'ancienne connexion");
    device.terminate();
  }
  device = ws;
  deviceSince = Date.now();
  ws.isAlive = true;
  log(`Téléphone connecté depuis ${req.socket.remoteAddress}`);

  ws.on('pong', () => (ws.isAlive = true));

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (msg.type === 'hello' || msg.type === 'status') {
      const { type, ...rest } = msg;
      deviceStatus = { ...rest, updatedAt: Date.now() };
      if (type === 'hello') log(`${rest.device ?? 'téléphone'} prêt`);
    } else if (msg.type === 'reply') {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      msg.ok ? p.resolve(msg.data ?? {}) : p.reject(new Error(msg.error || 'Erreur côté téléphone'));
    }
  });

  ws.on('close', () => {
    if (device === ws) {
      device = null;
      log('Téléphone déconnecté');
      for (const [id, p] of pending) {
        clearTimeout(p.timer);
        p.reject(new Error('Téléphone déconnecté'));
        pending.delete(id);
      }
    }
  });
  ws.on('error', (e) => log('Erreur socket :', e.message));
});

setInterval(() => {
  if (!device) return;
  if (!device.isAlive) return device.terminate();
  device.isAlive = false;
  device.ping();
}, 20_000);

/** Envoie un ordre au téléphone et attend sa réponse. */
function ask(cmd, binary) {
  return new Promise((resolve, reject) => {
    if (!device || device.readyState !== device.OPEN) return reject(new Error('Téléphone non connecté'));
    const id = String(nextId++);
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Le téléphone ne répond pas'));
    }, REQUEST_TIMEOUT);
    pending.set(id, { resolve, reject, timer });
    device.send(JSON.stringify({ ...cmd, id }));
    if (binary) device.send(binary, { binary: true });
  });
}

// ---------- HTTP ----------

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Fichier trop gros'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function serveStatic(pathname, res) {
  let file = path.normalize(path.join(STATIC_DIR, pathname));
  if (!file.startsWith(STATIC_DIR)) return send(res, 403, { error: 'Interdit' });
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(STATIC_DIR, 'index.html');
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

async function api(req, res, pathname, url) {
  const route = `${req.method} ${pathname}`;
  switch (route) {
    case 'GET /api/status':
      return send(res, 200, { connected: !!device, connectedSince: device ? deviceSince : null, ...(deviceStatus ?? {}) });

    case 'GET /api/messages':
      return send(res, 200, await ask({ type: 'getMessages' }));

    case 'PUT /api/messages': {
      const body = JSON.parse((await readBody(req, 1e6)).toString() || '{}');
      return send(res, 200, await ask({ type: 'setMessages', motivation: body.motivation }));
    }

    case 'POST /api/motivate': {
      const body = JSON.parse((await readBody(req, 1e5)).toString() || '{}');
      return send(res, 200, await ask({ type: 'motivate', text: body.text ?? null }));
    }

    case 'POST /api/wallpaper': {
      const target = url.searchParams.get('target') ?? 'both';
      if (!['home', 'lock', 'both'].includes(target)) return send(res, 400, { error: 'target = home | lock | both' });
      const image = await readBody(req, MAX_IMAGE);
      if (!image.length) return send(res, 400, { error: 'Image vide' });
      log(`Fond d'écran (${target}, ${(image.length / 1024).toFixed(0)} Ko) -> téléphone`);
      return send(res, 200, await ask({ type: 'wallpaper', target, size: image.length }, image));
    }

    default:
      return send(res, 404, { error: 'Route inconnue' });
  }
}

/** Traite une requête HTTP /motivation*. À appeler depuis redirect.js. */
async function handleRequest(req, res, url) {
  const pathname = strip(url.pathname);
  if (pathname.startsWith('/api/')) {
    try {
      await api(req, res, pathname, url);
    } catch (e) {
      send(res, e.message === 'Téléphone non connecté' ? 503 : 500, { error: e.message });
    }
    return;
  }
  serveStatic(pathname, res);
}

/** Traite la montée en WebSocket /motivation/device. */
function handleUpgrade(req, socket, head, url) {
  if (strip(url.pathname) !== '/device') return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
}

/** Envoie un fond d'écran au téléphone (utilisé par /set : image du signe). */
function pushWallpaper(image, target = 'both') {
  log(`Fond d'écran (${target}, ${(image.length / 1024).toFixed(0)} Ko) -> téléphone`);
  return ask({ type: 'wallpaper', target, size: image.length }, image);
}

module.exports = { BASE_PATH, isMotivation, handleRequest, handleUpgrade, pushWallpaper };
