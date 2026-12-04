# Aukko

Suomen- ja ruotsinkielinen moninpeli-juhlapeli: tuomari lukee kysymyskortin, muut täyttävät aukon omalla puhelimellaan.

## Arkkitehtuuri

Aukko on moninpeli-juhlapeli (suomi/ruotsi). Palvelin on yksi Node.js-prosessi. Pelien tila on muistissa, joten tietokantaa ei tarvita.

Asennus pitää pelin erillään koneen muista palveluista (esim. etj):

- peli ajetaan omalla järjestelmäkäyttäjällä `aukko`, jolla ei ole kotihakemistoa eikä kirjautumisoikeutta
- palvelin kuuntelee vain osoitteessa `127.0.0.1:3100`, ja ulkoa sinne pääsee vain nginxin kautta
- systemd estää kirjoittamisen levylle ja kotihakemistojen lukemisen, ja rajaa muistin 256 Mt:iin ja suorittimen 50 %:iin
- pelillä on oma aliverkkotunnus ja oma nginx-tiedosto, joten etj:n asetuksiin ei kosketa

Ohjeet olettavat Ubuntun tai Debianin, jossa nginx on jo asennettuna. Korvaa `peli.example.fi` omalla aliverkkotunnuksellasi.

---

## Kehitys omalla koneella

```bash
npm install
npm start            # http://localhost:3100
```

## Julkaisu Azure App Serviceen (suositus)

1. Azure-portaali → **Create a resource** → **Web App**.
   - Resource group: sama kuin etj:llä (esim. `etj-rg`)
   - Name: esim. `aukko-peli` → osoite `https://aukko-peli.azurewebsites.net`
   - Publish: **Code**, Runtime stack: **Node 20 LTS**, Operating System: **Linux**
   - Pricing plan: olemassa oleva App Service plan (jos sama alue ja Linux) tai uusi Free F1
2. **Deployment**-välilehti: Continuous deployment **Enable** → GitHub → `anssi-gi/aukko`, haara `main`.
   Azure lisää repoon GitHub Actions -työnkulun, joka julkaisee jokaisen pushin automaattisesti.
3. Luonnin jälkeen: Web App → **Settings → Configuration → General settings** → **Web sockets: On** → Save.
   (Jos plan ei ole Free: samalla **Always on: On**, ettei peli nukahda.)
4. Pidä instanssien määrä yhdessä (Scale out = 1): pelien tila on palvelimen muistissa.

Palvelin tunnistaa App Servicen (`WEBSITE_SITE_NAME`) ja kuuntelee silloin `0.0.0.0:$PORT`. Uudelleenkäynnistys
tai uusi julkaisu katkaisee käynnissä olevat pelit.

## Asennus virtuaalikoneelle GitHubista

### 1. DNS
Lisää A-tietue `peli` → virtuaalikoneen julkinen IP. Portit 80/443 ovat todennäköisesti jo auki Azuren NSG:ssä.

### 2. Lukuoikeus repoon (kerran)
Repo on yksityinen, joten koneelle tarvitaan *deploy key* (vain luku, vain tähän repoon):

```bash
sudo ssh-keygen -t ed25519 -N "" -f /root/.ssh/aukko_deploy -C "aukko-vm"
sudo cat /root/.ssh/aukko_deploy.pub
```

Lisää tulostettu avain GitHubissa: repo → Settings → Deploy keys → Add deploy key (älä ruksaa "Allow write access"). Sitten:

```bash
printf 'Host github-aukko\n  HostName github.com\n  User git\n  IdentityFile /root/.ssh/aukko_deploy\n  IdentitiesOnly yes\n' | sudo tee -a /root/.ssh/config
sudo ssh -o StrictHostKeyChecking=accept-new -T github-aukko   # "successfully authenticated" = ok
```

### 3. Asennus

```bash
sudo git clone github-aukko:anssi-gi/aukko.git /opt/aukko
sudo bash /opt/aukko/deploy/install.sh peli.example.fi sinä@esimerkki.fi
```

Skripti tarkistaa Noden ja portin, luo käyttäjän `aukko`, asentaa systemd-palvelun ja nginx-sivuston sekä hakee HTTPS-sertifikaatin. Jos portti tai verkkotunnus on jo muun palvelun käytössä, se pysähtyy muuttamatta mitään.

### Päivitys

```bash
cd /opt/aukko && sudo git pull && sudo bash deploy/install.sh peli.example.fi
```

## Julkaisu Dockerilla (esim. Railway)

```bash
docker build -t aukko .
docker run -p 3100:3100 aukko
```

Palvelu kuuntelee `$PORT`-muuttujan porttia (oletus 3100). Pysyvää levyä ei tarvita.

---

## Pöytänäyttö (TV)

Avaa televisiossa, läppärissä tai projektorilla osoite `https://<pelin-osoite>/?tv=KOODI` (tai etusivun kohta *Pöytänäyttö*).
Näyttö seuraa peliä katsojana: aulassa QR-koodi pelaajien liittymiseen, pelin aikana kysymys, vastanneet,
tuomarin kääntämät vastaukset, voittaja ja pisteet. Korttikäsiä ei näytetä. Enintään 10 näyttöä peliä kohden.

## Ylläpito

| Tehtävä | Komento |
|---|---|
| Tila | `systemctl status aukko` |
| Loki | `journalctl -u aukko -f` |
| Uudelleenkäynnistys | `sudo systemctl restart aukko` |
| Käynnissä olevat pelit | `curl http://127.0.0.1:3100/health` |

**Päivitys** (ks. yllä) käynnistää palvelun uudelleen, mikä katkaisee käynnissä olevat pelit, joten päivitä silloin, kun kukaan ei pelaa.

**Poisto:**

```bash
sudo systemctl disable --now aukko
sudo rm /etc/systemd/system/aukko.service /etc/nginx/sites-enabled/aukko /etc/nginx/sites-available/aukko
sudo systemctl reload nginx
sudo rm -rf /opt/aukko && sudo userdel aukko
# poista myös deploy key GitHubista ja rivit /root/.ssh/config-tiedostosta
```

## Omien korttien lisääminen

Kortit ovat kansiossa `cards/` tavallisina tekstitiedostoina, yksi kortti per rivi: `fi-kysymykset.txt`, `fi-vastaukset.txt`, `sv-fragor.txt` ja `sv-svar.txt`. Rivi, joka alkaa merkillä `#`, ohitetaan. Aukko merkitään kolmella alaviivalla `___`, ja kortissa voi olla enintään kaksi aukkoa. Muokkaa tiedostoa ja käynnistä palvelu uudelleen. Pelin luoja voi lisäksi lisätä pelikohtaisia omia kortteja aloitusnäkymässä.

## Rajat

- enintään 12 pelaajaa peliä kohden (myös virtuaalipelaajat; pelinjohtaja lisää ne aulassa tai kierrosten välissä) ja 300 samanaikaista peliä (`MAX_GAMES`)
- pelit, joissa ei ole ollut ketään 6 tuntiin, poistetaan
- yhdeltä yhteydeltä otetaan vastaan enintään 120 viestiä 10 sekunnissa, ja viestin enimmäiskoko on 16 kt
