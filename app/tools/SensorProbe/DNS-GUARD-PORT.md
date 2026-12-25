# DNS Guard port from Vetro 0.7.6 to 0.7.8
The Guard service and its simulated firewall tests were copied from the tested 0.7.6 implementation without modifying the firewall logic. The 0.7.8 hosts-based local DNS domain filter remains separate. Access the Guard on the DNS dashboard or via GET /dns-guard. POST requires a validated private IPv4 resolver and explicit confirmation to enable.

- In the initial network namespace, redirect outbound IPv4 UDP/TCP destination port 53 to the selected directly reachable private resolver. Preserve loopback DNS. Drop non-resolver/non-loopback DNS in the IPv4 filter, non-loopback IPv6 DNS, and TCP/UDP port 853.
- Do not claim coverage of other network namespaces, DNS-over-HTTPS (443), direct IP application traffic, or the interval before the Guard is restored. The status reports other detected namespaces and verified rule state. The local resolver address is entered only on the TV dashboard, not compiled into the source.
- Only Vetro-owned chains are changed. Each firewall mutation first saves IPv4/IPv6 rules locally under the existing Guard backup directory. Failed apply rolls back Vetro-owned chains; disabling does not flush unrelated rules.
- The previous desired resolver and ownership markers use their original local path. After startup, once the owning Vetro instance, root agent and launcher are ready and the command queue is idle, restore a previously enabled Guard if rules are absent. A partial/conflicting state is reported instead of forcibly replacing it. Never enable on a new installation without confirmation.

The current Art continuous recovery, night mode, photo restoration and CEC logic are unchanged. The preceding continuous preview is preserved at backup/art-continuous-preview-2026-12-25.

Test on the TV: confirm the dashboard shows applied/verified and the expected private resolver; inspect the resolver's query log for a UDP and TCP port 53 request directed by the TV to a different DNS IP; confirm normal network operation and then recheck after reboot. No live firewall actions or network diagnostics were uploaded.
