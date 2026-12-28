# Manual legacy hosts filter (2026-12-29)

Backup branch: `backup/v078-before-legacy-hosts-cleanup-20261229`, commit `aa49c02f6f3732771d896d04919c0100e1fb7e01`.

The legacy DNS panel returns to a manual on/off switch and exact-domain list with status, save, reload and undo. The added app profile checkboxes and catalog are no longer rendered. Original domain candidate and observation tools are optional under a closed-by-default subsection.

Compatibility: the existing controller and persisted profile format remain readable, including backups and old clients. The manual editor shows the full effective domain set, including any domains previously selected through profiles. Merely opening the dashboard changes nothing. A confirmed save uses the existing revision-checked, backed-up endpoint with an empty profile selection and the entire edited list as manual domains. Undo remains available; an old backup with profiles is again displayed as a flat effective list. A disabled list can be saved empty. Existing settings and rules are never automatically discarded. 

Native DNS lists, DNS Guard, network monitor, Art Mode, CEC and launcher implementation are unchanged. No private device data was added. Local tests: dns-profiles, dashboard-client-states, quick-ui, dns-lists, control-feedback. Actual TV verification and GitHub CI are separate. Reinstall the prior DNS Dashboard Cleanup WGT for rollback.
