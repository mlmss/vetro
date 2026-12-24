# HDMI 1 entry recovery

The previous recovery gate required adjacent confirmed Art and HDMI 1 states. A launcher or temporary busy command queue could suppress the repair. This change performs a bounded CEC check on the first confirmed HDMI 1 observation and on each subsequent confirmed entry, regardless of preceding app or source. Unknown state and temporary root unavailability do not themselves create a new entry. Pending recovery is canceled on root loss, non-HDMI 1 state, or an ambiguous write; no additional write is attempted without a new confirmed entry. Existing exact native state, CEC enablement, missing active source, HDMI 1 and standard/fast-mode guards remain unchanged. No receiver, volume, ARC or power command is added. Art wake, sensor and photo restoration code are unchanged.

## Validation

Automated tests cover direct and launcher/other-source entry, busy queue, first observation, unknown and disconnected state, active source, wrong port, ARC independence, and no retry after an uncertain write. Device verification: enable Fast CEC recovery with Kodi connected to HDMI 1, test Art -> power -> HDMI 1 and Art -> Home/launcher -> HDMI 1, check remote and audio. Repeat with wake automation enabled; ensure steady HDMI 1 does not generate repeated commands. No private device logs are included.

Rollback: use the previously tested package or `backup/art-wake-stable-2026-12-25` (unchanged source snapshot). The update keeps the existing opt-in CEC setting and Vetro port.
