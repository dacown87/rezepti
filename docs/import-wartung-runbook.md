# Import: regelmäßig prüfen

Der Import hängt an fremden Diensten, die sich ohne Vorwarnung ändern. Unit-Tests merken das nicht,
weil sie diese Dienste nachbauen. 2026 fielen dadurch zwei Ausfälle monatelang nicht auf: Groq
schaltete im Juli und August die eingestellten KI-Modelle ab, und seit dem 25.10. scheiterte jeder
Webseiten-Import am eigenen Adress-Check.

## Wann was prüfen

| Wann | Was | Wie |
|---|---|---|
| Jede Nacht, automatisch | KI-Modelle, Chefkoch, Webseite, TikTok, Instagram, Facebook, yt-dlp | CI-Job `ytdlp-health`; bei Rot schickt GitHub eine Mail |
| Nach jedem Deploy mit Änderungen am Import | dasselbe von Hand | `npm run import:health` |
| Monatlich | je ein echter Import pro Plattform **in der Production-App** (Links unten) | nur so fällt auf, wenn eine Plattform die Server-Adresse sperrt |
| Monatlich | Datum des letzten Docker-Builds | yt-dlp wird nur beim Bauen aktualisiert. Älter als 30 Tage: *docker-publish* neu starten |
| Vierteljährlich | angekündigte Abschaltungen bei Groq | https://console.groq.com/docs/deprecations |
| Vierteljährlich | Groq-Limits und Verbrauch | https://console.groq.com/settings/limits |
| Vierteljährlich | gemeldete Importfehler in der App | `/admin/bug-reports` |

**Einmalig einrichten:** Das GitHub-Secret `GROQ_API_KEY` fehlt (Stand 2026-12-25). Ohne das Secret
überspringt der nächtliche Lauf die KI-Modelle und warnt nur.

## Was tun bei einer Störung

| Meldung | Ursache | Lösung |
|---|---|---|
| `KI-Modell … gibt es bei Groq nicht mehr` | Modell abgeschaltet | Nachfolger von der Deprecations-Seite nehmen. Sofort: `GROQ_TEXT_MODEL` oder `GROQ_VISION_MODEL` in Northflank setzen. Danach Standard in `src/config.ts`, `.env.example` und `README.md` ändern |
| Webseite oder Chefkoch rot | Seite umgebaut oder eigener Fehler in `safeFetch` | Sind beide rot, zuerst `src/utils/safe-fetch.ts` prüfen, sonst den Fetcher |
| Plattform: `Your IP address is blocked` | Server-Adresse gesperrt | Bei TikTok `TIKTOK_PROXY_URL` setzen |
| Plattform: `Unexpected response`, `Unable to extract` | yt-dlp veraltet | Lokal `pipx upgrade yt-dlp`, für Production neu bauen |
| Plattform: `no such option` | falscher yt-dlp-Aufruf im Code | Option mit `yt-dlp --help` abgleichen |
| `erreichbar, aber das Rezept fehlt` | Beitrag geändert oder Kommentare werden nicht mehr geliefert | Link im Browser öffnen und vergleichen |

Plattformen lösen nur eine Warnung aus, weil sie Rechenzentren oft sperren. Kommt dieselbe Warnung
mehrere Nächte hintereinander, von Hand prüfen.

## Login-Daten

Der Import arbeitet ohne Anmeldung bei Instagram, TikTok, Facebook und YouTube. Beiträge, die nur
angemeldete Nutzer sehen, meldet die App mit „… zeigt diesen Beitrag nur nach Anmeldung, oder er wurde
gelöscht“. Beides lässt sich von außen nicht unterscheiden. Eigene Zugangsdaten gibt es nur für Cookidoo.

## Testlinks

Die Links mit dem erwarteten Rezept stehen im
[Import-Plan](superpowers/plans/2026-12-25-import-quellen-plan.md#echte-testlinks). Verschwindet ein
Beitrag, dort und in `scripts/import-health.ts` ersetzen.
