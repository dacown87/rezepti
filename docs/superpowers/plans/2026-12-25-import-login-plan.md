# Import mit eigener Anmeldung: Stand und Entscheidung

Stand 2026-12-25, Branch `feat/import-social-login` (baut auf `fix/import-models-tiktok-errors` auf).
**Status: wartet auf die Betreiber-Entscheidung. Nichts an der App gebaut.**

Recht: [Recherche](../../legal/2026-12-import-mit-eigener-anmeldung-recherche.md) (Ergebnis: spricht
gegen die Funktion).

## Schritt 1: Messung (offen)

- [ ] Testwerte eintragen: `INSTAGRAM_SESSIONID`, `FACEBOOK_C_USER`, `FACEBOOK_XS`,
  `TIKTOK_SESSIONID` fehlen in der `.env` (geprüft 2026-12-25). Zweitkonten verwenden. Für TikTok
  eventuell zusätzlich `sid_tt` (yt-dlp behandelt `sessionid` nicht ausdrücklich).
- [ ] Je Plattform zwei bis drei Links, die ohne Anmeldung nicht gehen
- [ ] `npx tsx scripts/import-login-measure.ts --env <Pfad zur .env> <Links>`
- Plattform ohne Gewinn fällt weg. Gemessen wird nur yt-dlp; Textbeiträge bei Facebook laufen über
  einen HTML-Abruf und sind damit nicht erfasst.
- Von der Heim-Adresse gemessen sagt das nichts darüber, was von der Server-Adresse aus geht.

## Schritt 3: Vergleich

| | (a) Cookies auf dem Gerät | (b) verschlüsselt auf dem Server | (c) kein Login: Screenshot/Text |
|---|---|---|---|
| Sicherheit | kein zentraler Bestand. Im Web kein sicherer Speicher: per Skript (XSS) lesbar, die App hat keine CSP | viele Sitzungen an einem Ort, auch in Backups (35 Tage); Schlüssel plus DB = Kontoübernahmen | keine Zugangsdaten |
| Recht | verstößt gegen Plattform-Bedingungen; Betreiber verantwortlich | wie (a), zusätzlich höheres Leak- und DSFA-Gewicht | klar am kleinsten |
| Sperrrisiko Nutzer | ja (Abruf von der Server-Adresse) | ja, wie (a) | keines |
| Aufwand für Nutzer | sehr hoch: Entwicklerwerkzeuge am Desktop, Facebook zwei Werte; am Handy praktisch nicht machbar; nach Abmelden oder Ablauf erneut | einmal am Desktop, dann überall; Kopieren genauso schwer | Screenshot machen |
| Bau | mittel | hoch (Tabelle, Routen, Löschfunktion, Backups) | klein bis null (Foto-Import gibt es) |

**Empfehlung: (c), kein Login.** Die Kopier-Hürde trifft gerade normale Nutzer, das Risiko tragen
Nutzer und Betreiber. Stattdessen den vorhandenen Weg bequemer machen:

- [ ] C1 Mehrere Screenshots in einem Import (heute genau ein Bild)
- [ ] C2 Teilen-Ziel der PWA (`share_target` fehlt im Manifest), Verfügbarkeit je Plattform prüfen
- [ ] C3 Bei „nur nach Anmeldung“ direkt zum Foto-Import führen, mit kurzer Anleitung

**Falls trotzdem Login:** (a), nicht (b), und nur:

- Plattformen mit gemessenem Gewinn, Hinweis auf Sperrrisiko und Zweitkonto vor dem Hinterlegen
- zuerst entscheiden, ob (a) im Web angeboten wird (CSP als Voraussetzung) oder nur nativ
- nur Inhalte des Erstellers, keine fremden Kommentare; Teilen dieser Importe gesperrt
- Cookie nie im Job-Objekt, Log, Fehlertext oder Bug-Report; temporäre Datei 0600, immer löschen;
  nie an Cobalt oder Groq; Bilder serverseitig speichern statt verlinken
- Freigabe je Konto wie bei Cookidoo (`cookidoo_access_grants`) begrenzt den Kreis; empfohlen

## Unabhängig von der Entscheidung

- [ ] **U1** Globale `data/facebook-cookies.txt` aus `src/fetchers/facebook.ts` entfernen (gilt für alle
  Nutzer). Klein, ohne Rechtsfrage; wartet auf das OK.
- [ ] **U2** TikTok: nur Kommentare des Erstellers übernehmen (`prioritizeComments`)
- [ ] **U3** Fehler (nur aus dem Code gelesen, nicht im Browser getestet): Im Web lässt sich der eigene
  Groq-Key nicht speichern, `expo-secure-store` hat dort kein Modul
  (`mobile/app/(tabs)/settings.tsx`, `handleSaveGroqKey`).
- [ ] **U4** Der August-Plan (Cookies verschlüsselt auf dem Server) ist damit neu zu entscheiden.
