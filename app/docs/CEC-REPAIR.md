# HDMI-CEC recovery, Vetro 0.7.8

Port the previously tested 0.7.6 CEC repair (including optional fast mode) to the live-sensor diagnostic baseline. No photo restoration, forced wake, sensor changes, DNS changes or other old features are imported. The old 0.7.6 CEC settings file is preserved; a separate v078 configuration starts disabled on first use.

Enable from **HDMI-CEC repair** in the dashboard. Standard mode verifies Kodi on HDMI 1; optional fast mode assumes fixed HDMI 1 wiring and skips discovery. Both gate the single stream-path setter on a native awake Art-to-HDMI1 viewer transition, CEC enabled, and absence of an active source. The root shell rechecks state immediately before writing. No CEC writes during native Art sleep or wake-to-Art transitions. Receiver/ARC availability is informational only; no receiver, volume, ARC or power setters. Polling native state is read-only and runs only while enabled; the effect of this polling on native sleep/wake must be tested separately on the TV.

Disable the previous external Kodi workaround before testing. Verify the remote works on return to HDMI 1, ARC sound remains unchanged (including with another receiver input), and natural sleep/wake still works. If not, disable recovery and compare. Fast mode sends at most one setter and verifies read-only; it never retries a write. No guarantee of wake reliability or recovery latency on 0.7.8 until tested.

Backup: `backup/before-v078-cec-recovery`, baseline `8269a123e68b5584bca2d2a4f724827baba4efe3`. The previous installable 0.7.8 live-sensor package is the rollback. No uninstall or factory reset. The preview workflow packages the existing sensor helper and the port on a separate feature branch.
