# Optional restart recovery for automatic night sleep (2026-12-28)

Backup: backup/pre-art-night-restart-2026-12-28, source 6e11d1cd2d82b59ab058868f3bc59643141c1e8e. DNS filtering, DNS Guard, CEC and photo restoration are unchanged.

Observed failure: the TV uptime showed a new boot after a previously successful native night sleep. The service retained its preference but intentionally refused to arm from unobserved sleep. The restart cause is unknown.

## Setup

While Art is visibly awake, disable automatic wake, then re-enable with the previous light threshold and night settings. Optional **Resume confirmed night sleep after TV restart** is off by default, including migrated preferences. It authorizes a best-effort recovery after an actual change of kernel boot ID, only when this service previously confirmed an automatically requested night sleep and still has a fresh checkpoint (at most 24 hours; invalid clocks fail closed). It is not a general wake-on-boot feature. A physical power key observed before the reboot clears the checkpoint. A key pressed during the reboot cannot be observed. Therefore opting in cannot guarantee that a deliberate power-off during the unobserved interval will be respected. Leave the option off if that risk is unacceptable.

The checkpoint requires accepted native night request plus exact asleep state, armed gate, fresh sensors and intact observers. It is not created for an unobserved native motion timeout, failed/uncertain sleep request, or manual shutdown. A new boot consumes the checkpoint atomically before opening listeners; recovery rechecks the exact asleep state after connecting all passive remote observers and fresh sensor streams. No power command is sent by this initialization. The ordinary guarded wake path still requires eligible motion/light, 5-second dwell, current exact native Art state, fresh streams and no observed physical power. One attempt only; subsequent startup without fresh checkpoint waits for awake Art. Same-boot restarts and unknown/non-Art startup states cannot authorize recovery. Existing wake, sleep and CEC commands are unchanged.

## Private diagnostic history

The existing saved settings file includes one optional Boolean. A separate local file next to it, suffix .history.json, stores a bounded ring of 80 coarse wake events and (if opted in) the confirmed night checkpoint. No network traffic, raw input key stream, photos, sensor samples, or account details are recorded. No upload is performed. Recent wake activity is visible in the Art dashboard and /art-wake. It shows state transitions, boot changes, night requests and results, observed power, and wake decisions. Boot ID is used locally only, not returned in status. File write failure removes recovery evidence as far as possible and is reported; physical TV test remains necessary. The ring is diagnostic, not comprehensive during downtime.

Tests cover startup opt-in, night sleep confirmation, reboot checkpoint consumption, fresh state/observer requirement, single wake, manual power, no recovery for stale/corrupt/no checkpoint/same boot/other app or startup power races. Existing Art, DNS, UI and source checks run unchanged.
