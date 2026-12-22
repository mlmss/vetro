# HDMI-CEC repair preview (Frame LS03D, Kodi on HDMI 1)
 
## Evidence and scope
On the tested Frame, the native Art app reports source -1 with HDMI1 remembered.
After returning to the TV viewer (source type 13, HDMI1), CEC remains enabled and
the receiver on ARC still reports connected, but HasActiveSource is 0 and the
TV reports its own name rather than Kodi. Kodi is still listed on port 1; the
receiver is on port 3. A manual call to
`org.tizen.tv.HdmiCec.SetDeviceStreamPathByHdmiPort i 1` restored remote control
almost immediately without an observed sound change. That one-off test is
hardware evidence; the automation itself still needs hardware testing.

## Optional fast recovery (fourth preview)
Manual hardware test dispatched the same port-1 command immediately on return
to HDMI1, while the CEC count was 0. The setter returned i 0, HasActiveSource
became i 1, but the active device name was initially empty and ARC reported
0. User observed remote operation after about five seconds instead of ten;
audio remained unchanged. This is a one-off hardware result, not a guarantee.
New optional Fast CEC recovery mode assumes Kodi is permanently connected
to HDMI1 and explicitly skips device enumeration. The default and migrated
settings retain standard recovery, which verifies the device list before
writing. Both require the native Art-to-HDMI1 transition, the correct viewer
and power state, CEC enabled, and no active source. After the fast command,
Vetro checks the source read-only for up to 15 seconds; it does not repeat
the setter or fall back automatically if verification fails. Switch to
Standard recovery in the dashboard if needed. ARC remains informational.
Backup: backup/before-cec-fast-mode. No other Vetro features changed.
Test fast on the TV with receiver on ARC and when another receiver input is
selected, and revert to standard if audio, input or remote behavior regresses.

## ARC-independent repair (third preview)
The second preview succeeded on the target hardware, with ARC audio preserved,
but the reported transition still took about ten seconds. The owner clarified
that the amplifier can use a different input, so ARC connection must never be
a prerequisite. Removed the pre-write ARC gate. The existing read after the
single stream-path call is informational only: ARC disconnected or unavailable
does not block or invalidate verified Kodi CEC recovery. All source, power,
CEC and unique Kodi-on-HDMI1 checks remain. No audio or receiver writes.
Tested with simulated ARC disconnected, with real-TV validation pending.
Previous working revision: backup/before-cec-arc-independent.
The change may or may not reduce latency, depending on enumeration timing.

## Discovery timing fix (second preview)
On the target TV a read-only trace during return to HDMI1 showed device counts
0, then 1, then 2 over roughly ten seconds; HasActiveSource stayed 0.
The first preview treated count 0 as invalid and never attempted recovery.
The second preview permits a short discovery window (15 seconds from observed
transition, max 32 read-only attempts, 500 ms between checks). It checks
as soon as Kodi is uniquely on HDMI1 and the ARC receiver reports connected,
even if only one CEC device is listed. It does not force ARC reconnection.
Only explicit WAIT results before any mutation are retried; terminal skip,
root errors, ambiguous results, a dispatched setter, input changes or
disconnection end the attempt. The deadline bounds dispatch, not completion
of an already running root command. The first preview remains backed up at
backup/before-cec-discovery-wait.

## Implementation
Disabled by default, stored separately from DNS, local-time and Local Art.
Vetro observes the native app, numeric and textual source and power status
through buxton. A directly observed Art -> HDMI1 transition triggers one
bounded discovery window and at most one stream-path mutation. Poll interval: 750 ms in Art, 2.5 seconds otherwise, excluding
command time. A busy root queue defers polling; a disconnected root agent, unknown status, sleep, another
app/input, or missed transitions disarm the gate. No fallback or write retries.
Before writing, checks current HDMI1 viewer/power, CEC enablement, absent
active source, exactly one device called Kodi on port 1. ARC is only read after the stream-path call. Rechecks the
viewer and active source immediately before the single stream path call.
Reads active device, active source and ARC status afterwards. No ARC/receiver,
volume, power, sensor, discovery or account commands. Stream-path changes
can still have indirect CEC/ARC effects. The in-flight root command cannot
be recalled once dispatched. No local network addresses or tokens stored
in source. No changes to the Local Art transport issue.

## Test and rollback
- Backup branch: backup/before-cec-repair (previous Local Art transport fix).
- Feature branch: feature/cec-repair; do not merge to main yet.
- Install the unsigned 8199 widget with the existing Apps2Samsung signing
  profile. Keep time automatic. Keep the previous widget and Kodi script.
- With HDMI1 selected, disable the old Kodi workaround temporarily, enable
  HDMI-CEC repair in Vetro, enter Art Mode for several seconds, return to
  HDMI1. Check remote control and ARC audio, then Refresh status. Repeat
  several times and test a transition where CEC already works. Check native
  Art motion/night/brightness behavior separately.
- If any regression, disable the new feature (no new CEC calls), re-enable
  the old Kodi workaround, and if needed reinstall the previous widget
  with the same signing profile and port. No persistent TV CEC setting is
  intentionally changed by this preview.
- Host tests: mocked buxton/busctl, no command when source active or wrong
  port, empty/partial device lists, ARC disconnected independence, expiry, input changes, command for the expected Kodi, state/gate logic, single mutation,
  persistent opt-in/off. Previous DNS/NTP/Art tests remain unchanged.
