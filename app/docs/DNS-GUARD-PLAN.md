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

## 2026-12-20: Experimentelle Implementierung (IPv4-DNAT)

- Vor der Codeänderung wurde der Dokumentationsstand `a1c96d770e57b14596b02185f9711983b811f32c` im Branch `backup/2026-12-20-before-dns-guard-code` gesichert.
- Entscheidung: DNS-Abfragen an externe IPv4-Resolver transparent zu einem im Dashboard eingegebenen privaten IPv4-Resolver umleiten; keine IPv6-Resolver-Freigabe. Die konkrete Adresse bleibt ausschließlich in der TV-Konfiguration, nicht im Git-Quellcode.
- Neuer Dienst: `app/service/dns-guard.js`. Eigene IPv4-NAT- und IPv4-/IPv6-Filterketten in der initialen Netzwerk-Namespace, jeweils mit eigenem Sprung am Anfang von OUTPUT; IPv4 TCP/UDP 53 wird per DNAT umgeleitet, mit Ausnahme von Loopback und dem gewählten Resolver. Die Filterketten verwerfen verbleibenden nicht freigegebenen DNS-Verkehr auf Port 53, IPv6 außerhalb von Loopback und TCP/UDP 853. Das ist keine DoH-Sperre.
- Die Implementierung verlangt Root, `nsenter`, `iptables`, `ip6tables`, beide save-Programme und einen direkt erreichbaren privaten IPv4-Resolver; fehlen Werkzeuge, wird die Aktivierung verweigert, selbst wenn IPv6 im LAN normalerweise nicht genutzt wird. Kompatibilität der konkreten Samsung-Firmware ist offen.
- Vor jeder tatsächlichen Aktivierung oder Deaktivierung werden die Firewall-Tabellen inkl. Zähler und die vorherige Guard-Konfiguration im privaten TV-Verzeichnis `/home/owner/share/vetro/dns-guard/backup.*` gesichert. Nur die eigenen benannten Ketten werden angelegt/entfernt; keine globale Firewall-Wiederherstellung oder Löschung. Ein Fehler während der Aktivierung löst einen Rückbauversuch aus; ein harter Abbruch, fehlende Werkzeuge oder veränderte Ketten können eine manuelle Prüfung erfordern. Status prüft die Anwesenheit der eigenen Regeln und Position der Sprünge, nicht tatsächliche Paketübertragung.
- Aktivierung erfolgt explizit über **DNS blocking → DNS guard · experimental → Enable redirect** nach Bestätigung. Der bisherige hosts-Filter bleibt unverändert. **Disable guard** nimmt die Regeln wieder heraus; noch bestehende Verbindungen können bis zum Ablauf des Connection-Tracking-Eintrags weiterhin umgeleitet werden. Der neue Guard ist standardmäßig aus.
- Root-API: GET/POST `/dns-guard`, über die vorhandene Vetro-Zugriffskontrolle. Eine gespeicherte aktive Konfiguration wird beim nächsten Vetro-Start nach Root-Verbindung einmal wieder angewendet, wenn keine eigenen Ketten vorhanden sind. Kein Schutz vor Root-Verfügbarkeit, vor Vetro-Start oder gegen spätere Firewall-Resets. Andere Netzwerk-Namespaces werden im Status als nicht abgedeckt gemeldet.
- **Restore the TV** erhält einen separaten Guard-Rückbau-Schritt. Vor Rückkehr zu einem älteren Build den Guard ausschalten. Falls Netzwerkzugriff gestört ist: Dashboard über die lokale TV-IP öffnen und deaktivieren; falls nicht möglich, lokale Wiederherstellung über den bereits vorhandenen Root-/Entwicklerzugang und Neustart erforderlich. Rückbau nur der eigenen Regeln, nicht blind die vollständigen gespeicherten Tabellen über fremde laufende Regeln zurückspielen. Vetro-Settings-Export enthält den neuen Guard noch nicht; dessen Konfiguration wird separat zusammen mit den Firewall-Snapshots auf dem TV gesichert.
- Tests: `app/tests/dns-guard.test.cjs` mit simulierter Firewall: IPv4-Validierung, IPv4-DNAT für TCP und UDP, IPv6-Sperre, Idempotenz, Sicherung, fremde OUTPUT-Regel bleibt, Fehlerinjektion und Rückbau sowie simulierte Wiederherstellung nach Neustart bestanden. JavaScript-Syntax für geänderte Module und gerendertes Dashboard geprüft; bestehende Tests `local-dns.test.cjs` und `dashboard-quick-render.test.cjs` bestanden. Bestehender `local-dns-observe.test.cjs` konnte in der Arbeitsumgebung nicht abgeschlossen werden, weil das dort fest verwendete `/tmp` fehlt. Gesamte CI und TV-Hardwaretest noch ausstehend.
- Kein Merge nach main, kein Release, keine Installation und keine Firewall-Änderung am realen TV.

### Hardware-Abnahme vor Freigabe

1. Technitium muss normale DNS-Abfragen über UDP und TCP auf Port 53 vom TV beantworten; TV-Dashboard über lokale IP öffnen. Zugang für Rückbau sicherstellen.
2. DNS-Guard-Status aktualisieren, lokale Resolveradresse eingeben, explizit aktivieren. Wenn Werkzeuge fehlen oder der Status teilweise aktiv ist: nicht von Schutz ausgehen.
3. In Technitium-Query-Log und Gateway-Paketmitschnitt prüfen: Anfragen von TV an externe klassische Resolver erscheinen am gewählten lokalen Resolver, keine ausgehenden UDP/TCP-Verbindungen des TV zu externen DNS-Zielen auf Port 53/853. Separat IPv6 und andere Netzwerk-Namespaces, Streaming-Apps, Standby/Kaltstart und Netzwerkwechsel prüfen.
4. Guard deaktivieren, alte Netzwerkeinstellungen/Funktionen verifizieren; vorhandene Firewall-Regeln und bestehender hosts-Filter müssen unverändert sein. Bei Problemen nicht erneut aktivieren, bis die Ursache geklärt ist.
5. Für Schutz vor Vetro-Start und gegen mögliche separate Netznamespaces zusätzliche Filterung am Gateway erforderlich. Beliebiges DNS-over-HTTPS kann weiterhin möglich sein.

## Apps2Samsung-Testpakete (2026-12-20)

- Vor Aktualisierung der Dokumentation: `backup/2026-12-20-before-test-package-doc` sichert den getesteten Code-Commit.
- Testpaket: `Vetro-0.7.6-DNS-Guard-Test.wgt`, Source-Revision `b387608c3637299640785eace0d738174c33c5b9`, 175 ZIP-Einträge, 2.829.535 Bytes, SHA-256 `9b611b51d1e0ac26f3fbf0ea7626051a983fbab7a23df50030fc81ccaeb80e99`.
- Rückkehrpaket aus dem unveränderten Fork: `Vetro-0.7.6-Original-Backup.wgt`, Source-Revision `7879bd2aedfd7aad40f1b23aa6247b4fe3725372`, 174 ZIP-Einträge, 2.816.181 Bytes, SHA-256 `379eb8b0a85a58c59a5b0e16d2cc9077059550fc09367b001312897644e670b9`.
- Alle Build-Eingaben wurden gegen ihre Git-Blob-SHA geprüft. Paketbau nach Apps2Samsung-Katalogrezept: `rooting/build.cjs` → `collectIntegration()` und `app/build.cjs` → `zip()`; anschließend ZIP-Integrität, Root-Agent, Nutzlasten und Guard-Datei geprüft. Keine Samsung-Zertifikate im Paket. Die Testdatei enthält die normale Root-Integration, keine App-only-Fassung.
- Unveränderte Paket-ID `vetrotvapp` und Versionsnummer 0.7.6; Build eindeutig durch Source-Revision unterscheidbar. Beide WGTs sind unsignierte lokale Test-/Backup-Pakete, keine GitHub-Releases. Apps2Samsung signiert mit dem eigenen Zertifikat.
- Vor Installation installierte Vetro-Version, Paket-ID, verwendetes Zertifikat und Dashboard-Port prüfen. Über **Quick settings → General → Settings file** die Einstellungen sichern. Apps2Samsung auf dem gleichen Gerät mit dem bisherigen Zertifikatsprofil verwenden. Eigene WGT auswählen. Bei neuer Paket-ID, Aufforderung zum Löschen der bestehenden App, Zertifikatswechsel oder abweichendem Port abbrechen und klären: parallele Vetro-Instanzen können sich Root-Dienste, Einstellungen und Port teilen. Kein Löschen der aktuellen Installation als Standardweg.
- Nach Installation gemäß Vetro-Installationsanleitung Host PC IP wieder auf 127.0.0.1 setzen, TV vollständig neu starten, Root und Dashboard prüfen. DNS Guard zunächst ausgeschaltet lassen; anschließend Hardware-Abnahme gemäß diesem Protokoll. Rückkehr: Guard zuerst deaktivieren und Status prüfen; Originalpaket mit demselben Zertifikat und derselben ID installieren. Rückkehrpaket ist kein Abbild der tatsächlich auf dem TV installierten Anwendung/TV-Einstellungen.
- Kein Test am Fernseher und keine reale Installation erfolgt. Die Paketdateien wurden dem Besitzer privat bereitgestellt.

## 2026-12-21: Portkorrektur vor Hardwaretest

- Besitzer meldet: Erstinstallation des Testpakets über Apps2Samsung erfolgreich; neue TV-App/Root funktionieren. Apps2Samsung zeigt nur einen installierten Vetro-Eintrag, aber Dashboards auf 8099 (Testversion) und 8199 sind erreichbar. Ein veralteter Hintergrunddienst oder zweite laufende Instanz ist zu vermuten, nicht verifiziert. Der Statusaufruf auf 8099 wurde vom Pairing-Gate mit 401 abgewiesen; keine DNS-Guard-Aktivierung bestätigt.
- Ursache des Portkonflikts: bisheriger Vetro-Port 8199, erstes Testpaket nutzte Standard 8099. Quellcode prüft denselben Pairing-Dateipfad und Cookie-Namen. Sicherheitsprüfung bleibt unverändert eingeschaltet.
- Vor der Dokumentationsänderung: `backup/2026-12-21-before-port8199-doc` sichert Stand `43d7efa078129dd75c1ca6922185484bebfc82b9`.
- Korrigierter Paketbau mit bestehender Build-Option `VETRO_PORT=8199`; keine Quellcode-/Versions-/Paket-ID-Änderung. Alle 182 bzw. 181 Eingabedateien erneut gegen Git-Blob-SHA geprüft. ZIP-Integrität, Root-Integration, Guard-Datei, Port in config.xml, index.html und service/build-info.js sowie Paket-ID verifiziert.
- `Vetro-0.7.6-DNS-Guard-Port8199.wgt` (Source-Revision `b387608c3637299640785eace0d738174c33c5b9`), 2.829.547 Bytes, SHA-256 `d099dcc4cba62077e6c2bf0b3b61606da30c7fc01fa5d331619df8724758a41a`.
- `Vetro-0.7.6-Original-Backup-Port8199.wgt` (Source-Revision `7879bd2aedfd7aad40f1b23aa6247b4fe3725372`), 2.816.193 Bytes, SHA-256 `61d02b32c90511e0d35d3224b7cc6b4e4e86b0e9ac41bd4076b73cb0cc6556d9`.
- Vor Installation Einstellungen sichern; mit bereits genutztem Apps2Samsung-Zertifikat und unveränderter Paket-ID installieren, nicht deinstallieren oder parallele Instanz anlegen. Vollständigen Kaltstart durchführen; prüfen, ob 8099 nicht mehr erreichbar ist und 8199 die Testversion mit Root und DNS Guard zeigt. Falls weiterhin beide Ports erreichbar sind: keine Aktivierung und keine Löschung, zunächst laufende Dienste diagnostizieren. Neu gebaute Pakete noch nicht auf dem TV getestet. Main bleibt unverändert.

## 2026-12-21: Erster Hardwaretest, UDP-Umleitung bestätigt

- Vor Dokumentationsänderung: `backup/2026-12-21-before-tv-test-record` sichert den vorherigen Commit `dea66bd1f1b499cdea94cf154044efe54c423520`.
- Besitzer meldet: Portkorrektur installiert, alter Port 8099 nicht mehr erreichbar, Vetro auf Port 8199 mit Root. Pairing zunächst erfolgreich, danach wiederholt 401; Besitzer schaltete für den Test Pairing bewusst in der vorhandenen Vetro-Einstellung aus. Keine Änderung der Authentifizierungslogik. In diesem Modus ist das Root-API für alle Geräte im LAN erreichbar; nur in vertrauenswürdigem, nicht öffentlich erreichbarem Netzwerk verwenden, Pairing nach Test nach Möglichkeit wieder einschalten.
- Vor Aktivierung: `state=off`, `applied=false`, `otherNamespaces=0`. Nach Aktivierung mit privatem IPv4-Resolver: `state=applied`, `applied=true`, `otherNamespaces=0`. Internet und gewöhnliche DNS-Auflösung am TV funktionieren laut Besitzer.
- Kontrolltest aus dem TV-Root-API: `nsenter -t 1 -n -- nslookup vetro-dns-test.example.com 8.8.8.8`. Ausgabe meldete nominell DNS-Server 8.8.8.8 und keine zugehörige Hostadresse (Exit 1). Im Technitium-Query-Log wurde tatsächlich eine Anfrage vom TV für genau diese Testdomain protokolliert: 2026-12-21 00:43:54, UDP, Recursive, 17,97 ms, NoError, AAAA. Damit wurde für diesen einzelnen UDP-Test die transparente IPv4-Umleitung zum lokalen Resolver nachgewiesen. AAAA ist der abgefragte Record-Typ, nicht der IP-Transport. Private IP-Adressen wurden nicht im Repository gespeichert.
- Noch offen: TCP-Test, Nachweis ausgehender Pakete am Gateway, IPv6/Port 853 und andere Anwendungen, Wiederherstellung nach Kaltstart mit aktivem Guard, Rückbau. Kein Nachweis einer lückenlosen Sperre (insbesondere DoH und vor Root-Verfügbarkeit) oder vollständige Hardware-Freigabe.

## 2026-12-21: TCP-Umleitung ebenfalls bestätigt

- Vor Dokumentationsänderung: `backup/2026-12-21-before-tcp-test-record` sichert Commit `bb9b0d0e025f272646a679e46eae93ae28d65995`.
- Fehlgeschlagene Ansätze zum Testen (keine Änderung der Firewall): `dig` nicht installiert; weder `nc` noch `busybox` als Netcat verfügbar; `node -e` von der Firmware-Signaturprüfung abgewiesen. Das sind Einschränkungen der Testwerkzeuge, keine Belege für eine fehlgeschlagene DNS-Umleitung.
- Erfolgreicher Test: DNS-over-TCP-Paket mit 2-Byte-Längenpräfix, QNAME `vetro-tcp-test.example.com`, QTYPE A, QCLASS IN, ID 0x2537, an `8.8.8.8:53` gesendet. Über die Root-Schnittstelle im initialen Netzwerk-Namespace, mit installiertem `curl` (TELNET-Transport) und `printf`; Empfang als Hex-Ausgabe. Antwort beginnt mit `00 6a 25 37 81 a0`, also passende Transaktions-ID und Antwortbit. curl meldete anschließend den erwarteten Zeitablauf beim Warten auf weitere Daten der Verbindung; nicht mit einem erfolglosen DNS-Request verwechseln.
- Technitium-Query-Log bestätigt dieselbe Anfrage vom TV: 2026-12-21 00:52:36, TCP, Recursive, 19,06 ms, NoError, `vetro-tcp-test.example.com`, A, IN. Damit ist die transparente Umleitung für gezielte UDP- und TCP-Anfragen an 8.8.8.8 auf diesem TV nachgewiesen. Private IP-Adressen bleiben außerhalb des öffentlichen Repositorys.
- Noch ausstehend: Kaltstart mit aktivem Guard, Rückbau, Überprüfung weiterer Namespaces/IPv6/Port 853 und externe Paketbeobachtung. Keine vollständige DoH-Sperre.

## Kaltstarttest nach erfolgreichem UDP-/TCP-Test

- Vor Dokumentationsänderung: `backup/before-cold-boot-test-record` sichert Commit `ebb0c50f3d466b49a660061ffa0f0dd5d3c2fb87`.
- Nach angefordertem Kaltstart mit aktivem Guard meldete der Besitzer erneut `enabled=true`, `state=applied`, `applied=true`, `otherNamespaces=0`; der konfigurierte private IPv4-Resolver blieb unverändert. Damit sind die Guard-Regeln nach dem Neustart im initialen Netzwerk-Namespace laut Status wieder aktiv.
- Der Status belegt Regelbestand, nicht lückenlosen Verkehrsschutz während der Bootphase. Paketmitschnitt am Gateway sowie erneuter UDP-/TCP-Netzwerktest nach Neustart bleiben optional zur vertieften Verifikation. DoH, Schutz vor Vetro-Start, separate zukünftige Netzwerk-Namespaces und Rückbau auf realer Hardware bleiben nicht vollständig geprüft.
- Keine Änderung am Hauptbranch und keine neue Paketversion erforderlich für den dokumentierten Teststand.
