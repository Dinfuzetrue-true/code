#!/usr/bin/env node
// Serveur de redirection « QR Wikipédia » + partie « motivation » (AntiScroll),
// dans un seul process / un seul conteneur.
//
//   GET  /                     → 302 vers la page Wikipédia du signe enregistré
//   GET  /set?k=CLE&s=NN       → enregistre le signe NN (01 Capricorne … 12 Sagittaire)
//                                et met signs/NN.jpg en fond d'écran du téléphone connecté
//   GET  /ping?k=CLE           → {"ok":true,"sign":NN,"name":"…"} (test depuis l'app)
//   /motivation*               → panel AntiScroll + WebSocket du téléphone (voir motivation.js),
//                                et JAMAIS redirigé.
//
// Variables d'environnement :
//   SECRET      clé obligatoire, partagée avec l'app (réglages secrets)
//   PORT        port d'écoute (8080 par défaut ; le reverse-proxy fait le HTTPS devant)
//   HOST        adresse d'écoute (127.0.0.1 par défaut : seul le reverse-proxy y accède)
//   STATE_FILE  fichier où le signe est mémorisé (par défaut ./state.json)
//   BASE_PATH   préfixe public de la partie motivation (par défaut /motivation)

'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const motivation = require('./motivation');

// Même ordre que dans l'app (src/magic.ts) : ordre de l'année civile.
const SIGNS = [
  'Capricorne',
  'Verseau',
  'Poissons',
  'Bélier',
  'Taureau',
  'Gémeaux',
  'Cancer',
  'Lion',
  'Vierge',
  'Balance',
  'Scorpion',
  'Sagittaire',
];
const wikiUrl = (n) =>
  'https://fr.wikipedia.org/wiki/' + encodeURIComponent(`${SIGNS[n - 1]} (astrologie)`.replace(/ /g, '_'));

const SECRET = process.env.SECRET || '';
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '127.0.0.1';
const STATE_FILE = process.env.STATE_FILE || path.join(__dirname, 'state.json');

if (!SECRET) {
  console.error("Variable d'environnement SECRET absente : ajoute SECRET=ta-cle dans la configuration du conteneur.");
  process.exit(1);
}
if (SECRET.length < 8) {
  console.error(`SECRET trop court (${SECRET.length} caractères, 8 minimum).`);
  process.exit(1);
}

// Fonds d'écran des signes (signs/01.jpg … signs/12.jpg), chargés une fois au démarrage.
const SIGN_IMAGES = SIGNS.map((_, i) => {
  const file = path.join(__dirname, 'signs', `${String(i + 1).padStart(2, '0')}.jpg`);
  try {
    return fs.readFileSync(file);
  } catch {
    console.error(`Image absente : ${file}`);
    return null;
  }
});

let sign = 12;
try {
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  if (Number.isInteger(saved.sign) && saved.sign >= 1 && saved.sign <= 12) sign = saved.sign;
} catch {}

const keyOk = (k) => {
  const a = Buffer.from(String(k || ''));
  const b = Buffer.from(SECRET);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// Jamais de cache : chaque scan doit relire le signe courant.
const NO_CACHE = { 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', Pragma: 'no-cache', Expires: '0' };

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json', ...NO_CACHE });
  res.end(JSON.stringify(body));
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const route = url.pathname.toLowerCase();

  // La partie motivation gère son préfixe elle-même, et n'est jamais redirigée.
  if (motivation.isMotivation(url.pathname)) return motivation.handleRequest(req, res, url);

  if (route === '/set') {
    if (!keyOk(url.searchParams.get('k'))) return json(res, 403, { ok: false });
    const n = Number(url.searchParams.get('s'));
    if (!Number.isInteger(n) || n < 1 || n > 12) return json(res, 400, { ok: false });
    sign = n;
    fs.writeFile(STATE_FILE, JSON.stringify({ sign }), () => {});
    console.log(new Date().toISOString(), 'signe =', n, SIGNS[n - 1]);
    // Fond d'écran du signe, sans retarder la réponse à l'app.
    const image = SIGN_IMAGES[n - 1];
    if (image)
      motivation
        .pushWallpaper(image, 'both')
        .then(() => console.log(new Date().toISOString(), "fond d'écran =", SIGNS[n - 1]))
        .catch((e) => console.log(new Date().toISOString(), "fond d'écran non changé :", e.message));
    return json(res, 200, { ok: true, sign, name: SIGNS[sign - 1] });
  }

  if (route === '/ping') {
    if (!keyOk(url.searchParams.get('k'))) return json(res, 403, { ok: false });
    return json(res, 200, { ok: true, sign, name: SIGNS[sign - 1] });
  }

  if (route === '/favicon.ico') {
    res.writeHead(404, NO_CACHE);
    return res.end();
  }

  // Toute autre adresse : redirection temporaire (302, jamais 301 qui serait mis en cache).
  res.writeHead(302, { Location: wikiUrl(sign), ...NO_CACHE });
  res.end();
});

// Montée en WebSocket : seule la partie motivation en ouvre (/motivation/device).
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  if (motivation.isMotivation(url.pathname)) return motivation.handleUpgrade(req, socket, head, url);
  socket.destroy();
});

server.listen(PORT, HOST, () =>
  console.log(`Serveur sur ${HOST}:${PORT} — QR → ${SIGNS[sign - 1]}, motivation sur ${motivation.BASE_PATH}`),
);
