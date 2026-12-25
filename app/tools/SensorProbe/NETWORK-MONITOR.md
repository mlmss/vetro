# Passive network monitor (first practical build)

Based on the 0.7.8 Art continuous/DNS Guard build. Source backup: backup/art-continuous-dns-2026-12-25. The two DNS filters, all Art wake/night logic and CEC repair are unchanged. Network Monitor is its own controller within the shipped DNS module so it does not add a service file to older updater command lists.

## Usage

Open DNS → Network Monitor. Check tools, then choose 30 seconds for the first device test. Start recording explicitly. Wait for the recording to end or click Stop, then Refresh. Latest summaries only show completed five-minute buckets or the final flushed partial bucket. For longer sessions use activity markers for Art, Art sleep, Kodi/HDMI, standby, startup, app tests and other. Export JSON (including metadata and markers) or CSV (rows only) while stopped. Clear requires explicit confirmation after exporting if desired. A previous capture is never overwritten automatically.

## Capture and limitations

A root child process starts only on request, in PID 1's mount and network namespaces. tcpdump uses any interface, no promiscuous mode, numeric TCP/UDP summaries, short snaplen, and a text FIFO. No pcap, packet payload, TLS interception or DNS contents are written. A portable AWK parser retains only timestamp bucket, direction, numeric peer IP/port, protocol, first/last timestamps, packet count and approximate payload byte count. The local addresses are collected at start; changes in addressing or other network namespaces can make coverage incomplete. Loopback and flows with both endpoints local are excluded. Application/process attribution, hostname association, pre-NAT DNS destinations, non-TCP/UDP protocols and exact wire bytes are not represented in this first version. Correlate timestamps and IPs with Technitium logs in the later analysis; a connection is not proven unnecessary just because it repeats or is unknown.

No periodic root-agent API polling is required by the recorder. Capture runs detached from the browser and can persist over a service restart if the process stays alive. A TV reboot or process termination can interrupt recording; no silent automatic restart. Monotonic uptime limits duration to the selected 30 s, 5 min, 1 h, 24 h, 48 h or 72 h. Aggregation is bounded to 2,048 flow groups per five-minute bucket and 30,000 persisted rows; overflow/unparsed counts are exposed and kernel drops are shown when available from tcpdump's exit summary. The session stops at its storage row limit. The current bucket may be lost if the device loses power or the worker crashes before flush. No automatic external requests or uploads are made by the monitor.

On-TV storage: /home/owner/share/vetro/network-monitor/session, private root permissions, one recording only. Status and paginated export are served through the existing authenticated Vetro dashboard. The LAN pairing preference is unaffected; if pairing is disabled anyone with dashboard access may see the local records. The Clear action removes only the monitor's known session files after the worker stops. Stop requests are session-ID scoped and signaled via a marker file; no general-purpose process kill or iptables mutation.

## Testing

Mock tcpdump, synthetic IPv4/IPv6 packet summaries, parser bounds, detached worker, markers, stop, paginated reads and confirmed clear are tested without real capture. The actual firmware's tcpdump output/flags and behavior during Art sleep must be verified by a short device test before a 24–72 h observation. If capture overhead interferes with normal sleep/wake, stop the monitor. Do not block destinations automatically from this data.

## Preview Fix 1: detached startup on Samsung firmware

On affected firmware the first preview failed before capture began: the executable-file signature check rejected the generated shell script, although running an inline shell command through nohup worked. The detached worker now uses `nohup /bin/sh -c` with a quoted static program and a separate inline AWK argument. No generated executable files, no signature-policy changes, and no firewall changes. Process identity is checked against the worker marker and session ID; legacy worker identities remain recognized. The old interrupted recording may be cleared explicitly; its files are still supported by cleanup. Local startup errors are written to worker.err. Regression checks use a simulated capture with quotes and multiline programs and verify no script files are generated. Device verification is still required.

Status re-reads final state after the worker exits, avoiding a stale running state during stop completion.
