# Local time probe – Entwicklungsprotokoll

## Ausgangsstand und Gerätebefund

- Ausgangscommit: d8203eefd01a2d724935b6f71b54c18029e096ca, der bisherige DNS-Guard-Entwicklungsstand mit erfolgreichen UDP-/TCP- und Kaltstarttests.
- Sicherung: `backup/before-local-time-probe`; separater Branch `feature/local-time-probe`. Der DNS-Guard-Branch und main bleiben unverändert.
- Benutzer meldet regelmäßige DNS-Abfragen nach `time.samsungcloudsolution.com`. Vetros DOMAIN-FILTER.md findet im Q80A-Image den HTTP-Pfad `/openapi/timesync`. Das ist kein Nachweis des konkreten Netzwerkprotokolls auf dem Besitzergerät; eine DNS-Umleitung an einen NTP-Server ist kein Ersatz für die HTTP-Schnittstelle.
- Lese-Diagnose auf dem TV: keine der geprüften Binärdateien ntpdate, ntpd, chronyd, sntp im PATH. `secure-clock.service` läuft, hat `ExecStart=/usr/bin/sc_init_instance` und benötigt `security-tzdaemon.service` (TrustZone). Install-WantedBy vdtizen-bootseq-delayed.target. Keinen dieser Dienste abschalten oder verändern: möglicher Einfluss auf DRM und sichere Uhr. Kein separat benannter time-client-Dienst gefunden; die Quelle der DNS-Abfragen ist noch nicht ermittelt.
- Die lokale FRITZ!Box ist laut Besitzer als NTP-Server aktiv. Die private Adresse wird nur im TV-Dashboard eingegeben; nicht im öffentlichen Quellcode gespeichert.

## Implementierung, Stufe 1 (read-only)

- `app/service/local-time.js`: einzelner SNTP/NTP-Read-only-Probe über die vorhandene Node-Laufzeit (UDP 123). Nur private IPv4-Adressen erlaubt; keine öffentlichen Resolver/NTP-Ziele. Begrenzung auf eine Anfrage pro fünf Sekunden und 4 Sekunden Timeout. Prüfung von Antwort-IP, UDP-Port, NTP-Version/Mode, Origin-Timestamp, Stratum, Leap-Indikator und plausiblen Zeitstempeln. Offset und Roundtrip nach vier Zeitstempeln. NTP ist unauthentifiziert; dies ist eine Schätzung, kein Nachweis einer vertrauenswürdigen Systemuhr.
- `POST /local-time/probe` benutzt vorhandene Dashboard-Authentifizierung und nimmt nur eine Serveradresse entgegen. Anzeige unter **DNS blocking → Local NTP time · diagnostic**; kein automatischer Probe, keine dauerhafte Einstellung und keinerlei Zeitänderung. Keine Änderungen an Secure Clock, TrustZone, DNS, Firewall, Firmware oder Boot-Diensten. Keine NTP-Sperre.
- Geplant: zunächst FRITZ!Box-Antwort und Abweichung am TV verifizieren. Danach entscheiden, ob ein lokaler regulärer Zeitabgleich auf diesem Modell sicher möglich ist; Samsung-Zeitabfragen erst nach Zuordnung des Prozesses und Prüfung auf Nebenwirkungen unterbinden.
- Tests: lokale simulierte NTP-Antwort, Offset/Delay, Era-Rollover, Adressvalidierung, falsche Origin-/Quelladresse, unsynchronisierter Server, Timeout und Rate-Limit bestanden. JavaScript- und gerenderte Dashboard-Syntax geprüft. DNS-Guard-Modul bytegleich zum zuvor getesteten Build; simulierter DNS-Guard-Regressionstest bestanden. Kein NTP-Server auf realem TV getestet, kein Full-CI-Lauf.
- Testpaket muss mit `VETRO_PORT=8199` und derselben Paket-ID/Version wie bisher gebaut werden. Vor Installation Vetro-Einstellungen sichern; voriges DNS-Guard-WGT mit Port 8199 bleibt das Rückkehrpaket. Keine parallele Instanz installieren, nach Installation Kaltstart und DNS-Guard-Status prüfen.

Referenz: RFC 5905 (https://www.rfc-editor.org/rfc/rfc5905).

## Apps2Samsung-Testpaket

- Sicherung vor Dokumentation: `backup/before-local-time-package-record`, Source-Revision `bdbf4d8119b3ace4c84984668ef2b659de66ab36`.
- `Vetro-0.7.6-DNS-Guard-NTP-Probe-Port8199.wgt`: 176 ZIP-Einträge, 2.835.799 Bytes, SHA-256 `712d9bc9320d4061e88007f3646bdd5af7d149fd2941139287fe1205f206b57a`. Alle 183 Build-Eingaben gegen Git-Blob-SHA geprüft. Port 8199, Paket-ID und Root-Integration sowie DNS-Guard-/NTP-Probe-Dateien und ZIP-Integrität geprüft. Keine Samsung-Zertifikate enthalten; Apps2Samsung signiert lokal. Paket dem Besitzer privat bereitgestellt.
- Rückweg: zuvor funktionierendes DNS-Guard-Paket `Vetro-0.7.6-DNS-Guard-Port8199.wgt` (SHA-256 `d099dcc4cba62077e6c2bf0b3b61606da30c7fc01fa5d331619df8724758a41a`) mit demselben Zertifikat und derselben Paket-ID. Dieses enthält denselben DNS Guard, keinen NTP-Probe. Keine Live-Installation oder TV-Zeitänderung erfolgt.

## Erster TV-Hardwaretest der lokalen Zeitquelle

- Vor Dokumentation: `backup/before-ntp-hardware-test-record` sichert Commit `8be0825f9649127271adb7e15ac5c33172ec9daf`.
- Besitzer meldet eine verifizierte Antwort des lokalen FRITZ!Box-NTP-Servers aus dem Vetro-Probe: Stratum 2, Offset +878,843 ms (Server minus TV), Roundtrip 13,779 ms, TV UTC 2026-12-21T00:21:47.337Z, geschätzte Server-UTC 2026-12-21T00:21:48.215Z, Clock unchanged.
- Damit funktioniert eine lokale NTP-Anfrage über UDP 123 aus der Vetro-Node-Laufzeit auf dem Besitzergerät. Offset ist eine einzelne, unauthentifizierte NTP-Schätzung; die Uhr des TV lag ungefähr 0,88 s hinter der Serverzeit. Keine Zeitänderung erfolgt. Private IP bleibt aus dem öffentlichen Repository.
- Samsung-Zeitabfragen wurden noch nicht einem konkreten Dienst/Prozess auf diesem TV zugeordnet. Vor Abschaltung oder Veränderung von Systemzeit/Zeitsynchronisation zunächst Technitium-Antworten und Häufigkeit sowie gegebenenfalls Zielverbindungen untersuchen; Secure Clock/TrustZone unangetastet lassen. Read-only-Probe bleibt vom DNS Guard unabhängig.
