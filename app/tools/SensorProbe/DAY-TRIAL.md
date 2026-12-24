# Experimental Art day trial

The opt-in day session has a 12-hour and 24-key ceiling. The two-hour dry run and one-wake modes remain available. A day session permits one guarded attempt per confirmed sleep cycle; no retry if awake state is not confirmed within 30 seconds. A physical power event, loss of a required observer or sensor, expiry, or a failed command stops the session. Start only while Art is awake. Stop before using other power-off mechanisms. The raw light threshold is adjustable and is not a calibrated lux value. Test the dry run and one wake first.

Personal photo restoration is a separate opt-in feature. It uses local personal-gallery selections and a new local configuration, optionally seeding the selection from the previous configuration without altering it. The idle watcher shares fresh native state when available; live Art API operations require a fresh confirmed awake state. Native settings and photo API sessions are mutually excluded. Existing settings controls remain unchanged; photo restoration does not send power commands.

These limits and the integration are experimental; on-device validation is required. Rollback: preceding Standby Fix WGT, using the same widget and signing certificate. Backup: backup/before-v078-art-day-trial.
