# Serveur de redirection « QR Wikipédia »

`https://qr.ant3ch.dev/` redirige vers la page Wikipédia du signe enregistré par l'app.

| Adresse | Effet |
|---|---|
| `GET /` (ou n'importe quel chemin) | 302 vers `fr.wikipedia.org/wiki/<Signe>_(astrologie)` |
| `GET /set?k=CLE&s=NN` | enregistre le signe `NN` (01 Capricorne … 12 Sagittaire) |
| `GET /ping?k=CLE` | renvoie le signe courant (bouton « Tester » de l'app) |

Le HTTPS est assuré par ton reverse-proxy existant : il doit transmettre `qr.ant3ch.dev` vers `127.0.0.1:8080`.
Si le proxy tourne sur une autre machine ou dans un conteneur, mets `HOST=0.0.0.0` dans le service.

## Avec Docker

L'image est construite par GitHub Actions à chaque push : `ghcr.io/dinfuzetrue-true/code:latest`.

```bash
echo "SECRET=ta-cle-secrete" > .env
docker compose up -d          # écoute sur 127.0.0.1:8080, signe gardé dans le volume qr-data
```

Ou sans compose :

```bash
docker run -d --name qr-redirect --restart unless-stopped   -e SECRET=ta-cle-secrete -p 127.0.0.1:8080:8080 -v qr-data:/data   ghcr.io/dinfuzetrue-true/code:latest
```

## Installation sans Docker (Debian/Ubuntu)

```bash
# 1. Node.js 18+
sudo apt install -y nodejs

# 2. Le script
sudo mkdir -p /opt/qr-redirect
sudo cp redirect.js /opt/qr-redirect/

# 3. Le service (mettre la clé secrète dans le fichier avant)
sudo cp qr-redirect.service /etc/systemd/system/
sudo systemctl enable --now qr-redirect

# 4. Reverse-proxy : qr.ant3ch.dev → http://127.0.0.1:8080
```

## Vérifier

```bash
curl -I https://qr.ant3ch.dev/                      # 302 + Location: …wikipedia…
curl "https://qr.ant3ch.dev/ping?k=CLE"             # {"ok":true,"sign":12,"name":"Sagittaire"}
journalctl -u qr-redirect -f                        # journal des changements de signe
```

