# DNS guard – Entwicklungsprotokoll

## 2026-12-20: Ausgangsstand und Analyse

- Ausgangsbranch: `main` (Vetro 0.7.6).
- Ausgangscommit: `7879bd2aedfd7aad40f1b23aa6247b4fe3725372`.
- Sicherungsbranch: `backup/2026-12-20-before-dns-guard`, unveränderter Quellcode am Ausgangscommit. Dies ist ein Git-Backup, kein Backup der TV-Firmware, TV-Einstellungen oder Signaturzertifikate.
- Entwicklungsbranch: `feature/dns-guard`; keine Änderungen an `main`.
- Untersuchte Dateien: `app/service/local-dns.js`, `app/docs/DOMAIN-FILTER.md`, `app/tests/local-dns.test.cjs`, `app/tests/local-dns-observe.test.cjs`, `README.md`.
- Befund: Der bestehende Filter bindet eine modifizierte hosts-Datei in Mount-Namespaces ein. Er lässt die DNS-Resolver unverändert. Direkt an eine DNS-Server-IP gesendete Pakete umgehen die hosts-Datei. Der bestehende Beobachtungsmodus erfasst nur UDP-Zielport 53 für sechs Sekunden in seinem Capture-Namespace; er ist kein Nachweis vollständiger Abdeckung.
- Die Vermutung, dass die Firmware 8.8.8.8 fest vorgegeben hat, ist für das konkrete TV-Modell noch nicht verifiziert.
- Noch keine funktionale Änderung, keine Firewall-Regel auf dem TV und kein Hardwaretest.

## Ziel und Grenzen

Optionaler, separater DNS-Guard, der klassisches DNS über UDP und TCP (Zielport 53) ausschließlich zu explizit erlaubten lokalen Resolvern zulässt. Andere Ziele einschließlich 8.8.8.8 sollen abgewiesen oder, nach gesonderter Entscheidung, zum lokalen Resolver umgeleitet werden. IPv4 und IPv6 berücksichtigen. Bestehende Domainfilter-Funktion separat erhalten.

DoT/DoQ (u. a. Port 853) gesondert behandeln. Beliebiges DNS-over-HTTPS auf Port 443 ist nicht vollständig von normalem HTTPS unterscheidbar; eine vollständige DNS-Sperrgarantie bei gleichzeitig freiem HTTPS-Zugriff ist daher nicht möglich. Direkt-IP-Verbindungen zu anderen Diensten sind ebenfalls nicht durch die Domainliste abgedeckt.

Für Root-unabhängigen Schutz und Schutz während des Bootvorgangs ist eine Egress-Firewall am Router/Gateway vorzuziehen. TV-seitige Regeln können durch Firmware-Änderungen, Netz-Namespace-Grenzen, fehlende Kernel-Unterstützung oder Neustarts unwirksam sein.

## Vor Umsetzung zu klären

1. TV-Modell, Firmware-/Tizen-Version, installierte Vetro-Version und Status des Root-Agenten.
2. Erlaubte lokale DNS-Resolver (IPv4/IPv6), Routermodell und gewünschtes Verhalten: sperren (kein externer Fallback) oder umleiten.
3. Diagnose ohne Konfigurationsänderung: vorhandene Firewall-Tools, Tabellen/Ketten, Netzwerk-Namespaces, Resolver, IPv6 und DNS-Zieladressen erfassen. Keine personenbezogenen Netzwerkdaten in öffentliche Commits aufnehmen.
4. Vor TV-Änderungen originale TV-Einstellungen und vorhandene Firewall-Regeln sichern; Recovery-Zugang und Rückweg verifizieren. Vor jeder neuen funktionalen Entwicklung den vorherigen Git-Stand mit einem eigenen Sicherungsbranch festhalten.

## Umsetzung und Abnahmekriterien (geplant)

- Separater opt-in-Schalter, standardmäßig aus; keine globalen Firewall-Flushes, keine Löschung fremder Regeln.
- Nur eigene eindeutig benannte Regeln/Ketten verwalten; vor Aktivierung Fähigkeiten prüfen, Duplikate verhindern, Fehler erkennen und eigene Änderungen zurückrollen. Status muss zwischen konfiguriert, nachweislich aktiv, teilweise aktiv und nicht verfügbar unterscheiden.
- Tests: erlaubter Resolver funktioniert; UDP/TCP zu nicht freigegebenen Resolvern (einschließlich 8.8.8.8) werden gesperrt bzw. gemäß gewählter Richtlinie umgeleitet; IPv6 separat prüfen; bestehende Regeln bleiben erhalten; Ausschalten entfernt ausschließlich eigene Regeln.
- Auf dem TV: Paketmitschnitt am Gateway, App-Funktion, Kaltstart, Netzwerkwechsel und Rückbau prüfen. Schutz bei fehlender Root-Verbindung oder vor Dienststart nicht zusichern.
- Bis zu Modell-/Netzwerkdaten und erfolgreicher Prüfung keine Aktivierung oder Veröffentlichung eines funktionalen DNS-Guards.

## Referenzen

- Bestehender Code: [local-dns.js](../service/local-dns.js).
- Bestehende Dokumentation: [DOMAIN-FILTER.md](DOMAIN-FILTER.md).
- Linux-Firewall: https://man7.org/linux/man-pages/man8/iptables.8.html und https://man7.org/linux/man-pages/man8/iptables-extensions.8.html.
