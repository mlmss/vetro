# Native Art motion timeout: early standby (2026-12-29)

Base / rollback: 307c01b649b5e6d41568e596bb149f634ea50c25 (backup/pre-art-standby-pm1-2026-12-29).

Observed on target: after ~31 minutes awake, a complete successful Art snapshot had PM1/fullpower/type4/screen0/standby for one second, then PM4/fullpower/type4/screen0/standby for 16 seconds, then PM4/lowpower/type4/screen0/suspend. The previous decoder called the first snapshot unknown and disarmed recovery. Sensors and three remote observers remained healthy, no reboot and no night-mode sleep request. This is the ordinary native motion sleep, not the previously observed deep night failure.

Recognize the exact PM1 standby snapshot only with all six successful native reads. It is not awake and never authorizes a power key. The existing bounded standby transition, physical power veto and final PM4 sleep guard remain intact. Tests replay the exact trace, manual power interruption, failed reads, and overdue transition. Deep standby, DNS, photos and CEC are unchanged. Hardware verification remains necessary.
