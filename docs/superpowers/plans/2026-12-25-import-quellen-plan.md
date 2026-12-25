# Import aus TikTok, Instagram, Facebook, YouTube: Stand und offene Punkte

Stand 2026-12-25, Branch `fix/import-models-tiktok-errors`.

**Ziel:** Ein Rezept wird gefunden, egal ob es in der Beschreibung, im Kommentar, gesprochen im
Video, als Text im Video oder in einem Bild steht. Gibt es keines, kommt eine klare Meldung, nie ein
leeres oder erfundenes Rezept.

**Prüfung:** `test/unit/import-recipe-sources.test.ts` enthält jede Kombination. Offene Fälle sind
dort mit `knownBug` markiert. Ist ein Fall behoben, wird der Test rot; dann `knownBug` durch `it`
ersetzen.

## Erledigt

- [x] Abgeschaltete Groq-Modelle ersetzt (`openai/gpt-oss-120b`, `qwen/qwen3.8-27b`)
- [x] TikTok: ungültige Option `--comments-limit` entfernt, Videodatei wird erkannt
- [x] TikTok: Einblendungen aus dem ganzen Video (27 Bilder als drei 3x3-Raster)
- [x] yt-dlp mit den Extras `default` und `curl-cffi` im Docker-Image
- [x] Verständliche Fehlermeldungen mit Tipp (`src/import-errors.ts`), leere Rezepte werden abgelehnt

## Leicht (erledigt 2026-12-25)

- [x] **L1** Instagram und Facebook: Videodatei erkennen (`%(ext)s` im Dateinamen fehlt)
- [x] **L2** Findet die KI im Text kein Rezept, danach Ton und Bild prüfen, statt aufzugeben
- [x] **L3** Ton vor Whisper mit ffmpeg herauslösen: Ein Facebook-Testvideo hatte 57 MB, zu groß für den Upload
- [x] **L4** YouTube: Beschreibung und Untertitel zusammen auswerten
- [x] **L5** Rezept-Kommentare bei Instagram und YouTube lesen, nur die des Erstellers selbst
- [x] **L6** Der KI ausdrücklich verbieten, Rezepte zu erfinden
- [x] **L7** Webseiten-Importe repariert: Der Adress-Check in `safe-fetch.ts` ließ seit 2026-10-25 jede Verbindung scheitern
- [x] **L8** Chefkoch: Portionen als Zahl brachen den Import ab
- [x] **L9** Klare Meldung für Beiträge, die nur nach Anmeldung sichtbar sind
- [x] **L10** Regelmäßige Prüfung: `npm run import:health` und [Runbook](../../import-wartung-runbook.md)

## Später

- [ ] **S1 Einblendungen bei Instagram, Facebook und YouTube.** `extractTextFromVideoFrames` aus
  `src/fetchers/tiktok.ts` herausziehen und in der Pipeline als Stufe nach dem Ton aufrufen.
  Hängt praktisch an S4, weil jedes Video fast das ganze Minutenlimit verbraucht.
- [ ] **S2 Instagram-Bilderposts und Carousels.** yt-dlp bricht mit „No video formats found“ ab. Mit
  `--ignore-no-formats-error` kamen beim Testpost Beschreibung und alle fünf Bild-URLs. Der Fetcher
  muss dafür Playlists mit Bild-Einträgen lesen. Die KI nimmt höchstens drei Bilder pro Anfrage.
- [ ] **S3 Mengen aus Einblendungen genauer lesen.** Im Test wurde aus „4 EL Zucker“ zweimal „1 EL“.
  Ideen: gleiche Bilder aussortieren und dafür größer zeigen, oder jede Menge doppelt lesen.
  Bis dahin zeigt die App einen Hinweis.
- [ ] **S4 Groq-Tarif (Betreiber).** Bildmodell im aktuellen Tarif: 7.000 Eingabe- und 1.000
  Ausgabe-Tokens pro Minute, also etwa ein TikTok-Video pro Minute für alle Nutzer zusammen.
- [ ] **S5 Rezept auf mehrere Stellen verteilt**, zum Beispiel Zutaten in der Beschreibung und
  Zubereitung nur gesprochen. Heute endet die Suche, sobald eine Stelle etwas liefert.
- [ ] **S6 Kommentare bei TikTok und Facebook.** yt-dlp liefert sie nicht. Es bräuchte einen
  Drittanbieter (Kosten, Datenschutz). Bis dahin erklärt die Meldung, wie man den Text einfügt.
- [ ] **S7 yt-dlp aktuell halten.** Das Image bekommt nur beim Bauen eine neue Version. Ohne Merge
  veraltet sie. Idee: wöchentlicher automatischer Neubau.
- [ ] **S8 Production prüfen (Betreiber).** Sind in Northflank `GROQ_TEXT_MODEL` oder
  `GROQ_VISION_MODEL` gesetzt? Dann gelten diese Werte. Blockiert TikTok die Server-IP? Falls ja:
  `TIKTOK_PROXY_URL`.
- [ ] **S11 GitHub-Secret `GROQ_API_KEY` anlegen (Betreiber),** damit der nächtliche Lauf auch die KI-Modelle prüft.
- [ ] **S9 Cobalt.** Die öffentliche Adresse verlangt eine Anmeldung und liefert ohne
  `COBALT_API_KEY` nichts. Entweder einrichten oder den Umweg entfernen.
- [ ] **S10 Datenschutztext.** Prüfen, ob die eigenen Kommentare des Erstellers (L5) im Abschnitt „Rezept-Import mit KI“
  genannt werden müssen.

## Echte Testlinks

| Fundort | Link | Muss herauskommen |
|---|---|---|
| Beschreibung | tiktok.com/@juliuscroonen/video/7265990521036868897 | Brownie: 200 g Mehl, 150 g Zucker, 50 g Backkakao, 2 TL Backpulver, 5 EL Apfelmus, 180 ml Wasser |
| Beschreibung | instagram.com/reel/DVfsmGljoLZ | Dinkelbrot: 650 g Dinkelmehl, 15 g Hefe |
| Kommentar | instagram.com/reel/DhLho3ehVRM | Rote-Bete-Täschchen: 2 Rote Beten, 3-4 Gewürzgurken, ca. 100 g Schmelzkäse, Walnüsse, 2 Knoblauchzehen |
| Kommentar | tiktok.com/@kilic_story/video/7135786112232082694 | Hinweis, dass das Rezept in den Kommentaren steht |
| Einblendung | tiktok.com/@knowledge.kitchen/video/7194884565670989102 | Nusskuchen: 2 Eier, 4 EL Zucker, 5 EL Öl, 10 EL Milch, 200 g Haselnüsse, 1 Packung Backpulver, 180 Grad, 30 Minuten |
| Gesprochen | facebook.com/rezeptelernen/videos/reels-rezepte-reel/1509943906843401 | Fleischgericht mit Zutaten und Schritten |
| Bilder | instagram.com/p/DUKZ2VwiH8f | Drei Frühstücksideen (Beschreibung und fünf Bilder) |
