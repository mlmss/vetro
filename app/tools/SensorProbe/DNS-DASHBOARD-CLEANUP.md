# DNS dashboard cleanup (2026-12-28)

Backup: branch `backup/v078-before-dns-dashboard-cleanup-20261228`, commit `45e11eec09606eb051d767e23ad0d073db3fb39f`.

- Native dnsmasq lists and custom rules are the primary DNS panel; DNS Guard stays visible, with fallback/not-active state explicitly shown.
- Network monitor is a closed-by-default diagnostic section; capture, exports and storage are unchanged. Its summary indicates an active capture. It is not required for DNS filtering.
- Legacy hosts filter is closed by default, still editable and recoverable. Saved or active legacy rules produce a separate warning because the native allowlist does not override them. No automatic migration or deletion.
- Privacy quick settings show native filter state rather than a legacy switch. Existing telemetry/update quick wins retain their backend behavior; text explicitly distinguishes legacy entries from native rules.
- No changes to DNS rules, firewall, startup configuration, Art Mode, CEC, launcher, app-disable behavior or telemetry storage. No device addresses, logs or credentials are stored in this commit.

Verification: quick-ui, dashboard-client-states, dns-lists and network-monitor tests passed locally. The TV itself must still be checked after installation. The Apps2Samsung package remains unsigned, port 8199. Roll back by reinstalling the previous Launcher App Tile package or rebuilding the backup branch; existing saved options remain on-device.
