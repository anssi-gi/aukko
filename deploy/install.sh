#!/usr/bin/env bash
# Aukko – asennus/päivitys Ubuntu/Debian-virtuaalikoneelle GitHub-kloonista.
# Ensiasennus:  sudo git clone git@github.com:anssi-gi/aukko.git /opt/aukko
#               sudo bash /opt/aukko/deploy/install.sh peli.example.fi [sähköposti-certbotille]
# Päivitys:     cd /opt/aukko && sudo git pull && sudo bash deploy/install.sh peli.example.fi
# Skripti ei muuta muiden palveluiden asetuksia: kaikki tiedostot ovat nimellä "aukko".
set -euo pipefail

DOMAIN="${1:-}"
EMAIL="${2:-}"
PORT=3100
APP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
say(){ printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die(){ printf '\n\033[1;31mVIRHE: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Aja komento sudolla: sudo bash $0 $*"
[ -n "$DOMAIN" ] || die "Anna aliverkkotunnus, esim: sudo bash $0 peli.example.fi"
[[ "$DOMAIN" =~ ^[a-zA-Z0-9.-]+$ ]] || die "Virheellinen verkkotunnus: $DOMAIN"

say "1/6 Tarkistetaan Node.js"
NODE="$(command -v node || true)"
if [ -z "$NODE" ] || [ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
  echo "Node.js puuttuu tai on vanhempi kuin 18 – asennetaan Node 20 (NodeSource)."
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
  NODE="$(command -v node)"
fi
echo "Node: $NODE $("$NODE" -v)"

say "2/6 Tarkistetaan portti $PORT"
if ss -ltnp 2>/dev/null | grep -q ":$PORT "; then
  if ss -ltnp | grep ":$PORT " | grep -q 'node' && systemctl is-active --quiet aukko 2>/dev/null; then
    echo "Portti on Aukon käytössä (päivitys)."
  else
    ss -ltnp | grep ":$PORT " || true
    die "Portti $PORT on jonkin muun palvelun käytössä. Muuta PORT-rivi tämän skriptin alussa."
  fi
else echo "Portti $PORT on vapaa."; fi

say "3/6 Asennetaan riippuvuudet hakemistoon $APP"
[ -f "$APP/server.js" ] || die "server.js puuttuu hakemistosta $APP – aja skripti repon deploy-kansiosta."
id aukko >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin aukko
(cd "$APP" && npm ci --omit=dev --no-audit --no-fund)
chown -R root:root "$APP"
chmod -R a+rX "$APP"

say "4/6 Käynnistetään systemd-palvelu"
sed -e "s#^ExecStart=.*#ExecStart=$NODE $APP/server.js#" -e "s#^WorkingDirectory=.*#WorkingDirectory=$APP#" -e "s#^Environment=PORT=.*#Environment=PORT=$PORT#" \
  "$APP/deploy/aukko.service" > /etc/systemd/system/aukko.service
systemctl daemon-reload
systemctl enable aukko >/dev/null 2>&1
systemctl restart aukko
ok=""
for i in $(seq 1 10); do
  if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then ok=1; break; fi; sleep 1
done
[ -n "$ok" ] || { journalctl -u aukko -n 30 --no-pager; die "Palvelu ei käynnistynyt (loki yllä)."; }
echo "Palvelu vastaa: $(curl -fsS "http://127.0.0.1:$PORT/health")"

say "5/6 nginx-asetukset"
command -v nginx >/dev/null || die "nginx puuttuu. Asenna: apt-get install -y nginx"
if [ -d /etc/nginx/sites-available ] && [ -d /etc/nginx/sites-enabled ]; then
  CONF=/etc/nginx/sites-available/aukko; LINK=/etc/nginx/sites-enabled/aukko
else
  CONF=/etc/nginx/conf.d/aukko.conf; LINK=""
fi
if grep -rqs "server_name[^;]*\b$DOMAIN\b" /etc/nginx --exclude=aukko --exclude=aukko.conf; then
  die "Verkkotunnus $DOMAIN on jo jonkin toisen nginx-sivuston käytössä. Valitse toinen aliverkkotunnus."
fi
if [ -f "$CONF" ] && grep -q "managed by Certbot" "$CONF"; then
  echo "Olemassa oleva HTTPS-asetus säilytetään (päivitys)."
else
  sed -e "s/peli\.example\.fi/$DOMAIN/" -e "s#127\.0\.0\.1:3100#127.0.0.1:$PORT#g" "$APP/deploy/nginx-aukko.conf" > "$CONF"
  [ -n "$LINK" ] && ln -sf "$CONF" "$LINK"
fi
if ! nginx -t 2>/tmp/aukko-nginx.txt; then
  cat /tmp/aukko-nginx.txt
  rm -f "$CONF"; [ -n "$LINK" ] && rm -f "$LINK"
  die "nginx-asetus ei kelpaa – Aukon tiedosto poistettiin, muut sivustot ennallaan."
fi
systemctl reload nginx
echo "nginx ok: $CONF"

say "6/6 HTTPS (Let's Encrypt)"
IP_DNS="$(getent ahostsv4 "$DOMAIN" | awk '{print $1; exit}' || true)"
IP_ME="$(curl -fsS -4 --max-time 5 https://api.ipify.org 2>/dev/null || true)"
if [ -z "$IP_DNS" ]; then
  echo "DNS-tietuetta $DOMAIN ei vielä löydy. Lisää A-tietue → ${IP_ME:-koneen IP} ja aja skripti uudelleen."
elif [ -n "$IP_ME" ] && [ "$IP_DNS" != "$IP_ME" ]; then
  echo "DNS osoittaa $IP_DNS, mutta koneen IP on $IP_ME. Korjaa A-tietue ja aja skripti uudelleen."
elif grep -q "managed by Certbot" "$CONF"; then
  echo "HTTPS on jo käytössä."
else
  command -v certbot >/dev/null || apt-get install -y certbot python3-certbot-nginx
  if [ -n "$EMAIL" ]; then certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$EMAIL" --redirect
  else certbot --nginx -d "$DOMAIN" --redirect; fi
fi

say "Valmis!"
echo "Peli:       https://$DOMAIN   (ennen HTTPS:ää http://$DOMAIN)"
echo "Tila:       systemctl status aukko"
echo "Loki:       journalctl -u aukko -f"
echo "Päivitys:   cd $APP && sudo git pull && sudo bash deploy/install.sh $DOMAIN"
exit 0
