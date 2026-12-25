# Import mit eigener Anmeldung: Stand und Entscheidung

Stand 2026-12-25, Branch `feat/import-social-login` (baut auf `fix/import-models-tiktok-errors` auf).
**Entschieden am 2026-12-25: kein Login. Screenshot und Text bequemer, gebaut auf diesem Branch.**

Recht: [Recherche](../../legal/2026-12-import-mit-eigener-anmeldung-recherche.md) (Ergebnis: spricht
gegen die Funktion).

## Gebaut

- [x] Bis zu 5 Fotos oder Screenshots je Import; jedes Bild wird einzeln gelesen, dann entsteht ein Rezept
- [x] Teilen an die installierte Web-App (`share_target`): Bilder, Text, Links
- [x] Nach fehlgeschlagenem Link direkte Knöpfe zu Screenshot und Text; die Meldung „nur nach Anmeldung“ erklärt den Weg
- [x] Globale `data/facebook-cookies.txt` entfernt
- [x] TikTok übernimmt nur Kommentare des Erstellers (heute liefert yt-dlp dort keine, S6)
- [x] Eigener Groq-Key lässt sich im Web speichern (localStorage, beim Abmelden gelöscht)

## Noch zu prüfen (nicht getestet)

- [ ] Im Browser: mehrere Bilder wählen, Key speichern
- [ ] Android, installierte PWA: aus Galerie und Instagram teilen. Erst nach Deploy und Übernahme des
  Service-Worker-Updates. iOS unterstützt `share_target` nicht.
- [ ] Ein echter Import mit 5 Screenshots: Ein Import zählt **einmal** im Tageslimit, kostet aber bis zu
  6 KI-Aufrufe, und der Groq-Tarif erlaubt nur 7.000 Bild-Tokens je Minute (S4).

## Datenschutztext: Entwurf, braucht Freigabe (vor dem Merge)

§10, nach dem ersten Satz ergänzen:

> Hast du einen eigenen Groq-Schlüssel hinterlegt, wird er auf deinem Gerät gespeichert, im Browser im
> lokalen Speicher; beim Abmelden im Browser wird er gelöscht. Was du aus einer anderen App an
> RecipeDeck teilst, liegt bis zum Öffnen des Imports auf deinem Gerät zwischengespeichert.

§6: „dein hochgeladenes Foto“ → „deine hochgeladenen Fotos oder Screenshots“.

## Später: andere Wege zum Login (nur Recherche)

- Native App: Anmeldung auf der echten Plattform-Seite in einer WebView, Cookies bleiben auf dem Gerät.
  Braucht native Builds (geparkt) und eine neue Rechtsprüfung; Plattform-Verbot und Sperrrisiko bleiben.
- Offizielle Schnittstellen der Plattformen (oEmbed u. ä.): prüfen, was sie heute hergeben.
- Browser-Erweiterung, die den sichtbaren Beitragstext an die App übergibt, ohne Zugangsdaten.
- Die Login-Messung (`scripts/import-login-measure.ts`) ist vorbereitet, aber nie gelaufen.
