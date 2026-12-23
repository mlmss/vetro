# Native Art Mode sensor settings and diagnostics (0.7.8)

## Scope and baseline

This branch is based on upstream v0.7.8 (4b48992c99ae68e55371971b819a96ead9f69cb8). The earlier 0.7.6 custom work remains independently archived on `backup/before-v078-sensor-diagnostics` (6a4a14fdc1250f4261a57c65c34c96f32617638a). Do not merge unrelated custom features until the native wake behavior is characterized. The TV can be tested without a factory reset, removing the current installation, or changing the Samsung account state.

## Observations

- Native art display works with the account signed out. A local Art WebSocket request to select an already imported personal photo works.
- Wake behavior is intermittent on both earlier custom builds and upstream 0.7.8. A fully visible Art screen reports `memory/pm/state = 1` and foreground `org.tizen.art-app`.
- A failed wake with a red standby LED reported PM state 4 and foreground `com.samsung.tv.csfs`, unlike earlier Art sleep observations (state 4 and `org.tizen.art-app`). State 4 alone is insufficient to identify Art sleep.
- The display remained on for over the configured five-minute timer while the room was occupied. This suggests presence detection may work while Art is awake, but does not establish how the sensor behaves in standby.
- `memory/motion-sensor-service/motion_detection_result_prd` remained 0 during both sampled screen-on and failed-wake states. The generic `detectionresult` key was empty, and several other memory sensor keys were 0; owner and root reads agreed. Do not equate any of these values with the physical sensor's current state until verified.
- System setting `db/motion-sensor-service/sensitivity_prd` returned 3. Other older-looking Art database keys disagreed with the observed application state: do not modify those keys or treat them as authoritative.

## Stage A: native settings (no automation)

Use one-shot requests to the TV's own Art API, only after the native state confirms that the Art display is awake. Resolve and target the distinct Art host for every session. Close each session on completion, denial, or timeout; do not reconnect automatically.

| Setting | Read via Art API | Write status |
|---|---|---|
| Brightness | get_artmode_settings | verify on device before enabling write |
| Color temperature | get_artmode_settings | verify on device before enabling write |
| Motion sensitivity | get_artmode_settings | verify on device before enabling write |
| Motion sleep timer | get_artmode_settings | set_motion_timer previously verified on 0.7.6; retest on 0.7.8 |
| Automatic brightness sensor | get_artmode_settings | verify on device before enabling write |
| Night mode | not confirmed | do not expose a writable control until supported and verified |

Show only supported settings and the device-reported ranges or enum choices. Require a deliberate user action per change; validate values on the service, capture original and immediately prior values locally before dispatch, read back after writing, and clearly distinguish confirmed success from uncertain outcome. Preserve the existing native behavior. Never write directly to unverified VCONF keys. Do not wake the display, change the selected artwork, or start a periodic WebSocket connection as part of this stage.

## Stage B: sensor diagnosis (separate experiment)

Observed native libraries: `libcapi-system-sensor.so.0.2.5`, `libmotion-sensor.so.0.1`, `libmotion-sensor-impl-sec.so`, `libsensor-hal-motion-sensor.so`. The native API exposes sensor enumeration/metadata and listener functions (including `sensor_get_sensor_list`, `sensor_get_name`, `sensor_get_type`, `sensor_get_uri`, `sensor_create_listener`, `sensor_listener_set_event_cb`, `sensor_listener_start` and `sensor_listener_stop`).

1. Confirm the ABI and supported sensor types on this firmware. Start with metadata-only enumeration; do not open raw I2C/SPI or call proprietary hardware control functions.
2. Create a separate, signed diagnostic helper compatible with the supported execution environment. An existing native sensor listener may change sensor power demand or timing, so a short explicit observation is an experiment, not a completely passive read. No listener on boot, no auto-repeat.
3. Guard a short manual session with a fixed deadline and release the listener on completion/failure. Verify values by comparing motion versus no motion and changing room illumination. Show unknown/unverified values as unknown rather than "no motion".
4. Compare visible Art mode, motion sleep, night sleep and red-LED standby. Record native foreground app and power state with each sample. Re-test ordinary sleep/wake without any helper running.

## Rollback and acceptance

- Preserve the currently installed working 0.7.8 and the earlier customized installation package. Do not uninstall or factory reset. Save Vetro settings and native sensor values before any write.
- No main-branch changes, no device-specific IPs, account data or photo IDs in this repository.
- Stage A acceptance: read values, set one validated value, verify by fresh read, restore previous value; verify native sleep/wake separately without active API connections.
- Stage B acceptance: demonstrate known motion/no-motion samples and an unchanged baseline after closing the helper; do not present inferred values as measurements.
- Image restoration, DNS, NTP, CEC and launcher changes remain separate.

Status: investigation and implementation plan only; no executable changes introduced by this document.

## Stage A implementation

The preview under Quick settings > Experimental > Native Art Mode settings uses authenticated `POST /native-art-settings`. Inspect and change run once, require the native Art screen to be awake, and close the channel afterwards. A change requires the expected prior value, explicit confirmation, a supported value, atomic on-TV backup (`/opt/usr/home/owner/share/vetro-native-art-settings-backup.json`), and a fresh readback. The UI shows original and previous values so the same control can restore them. Unverified night mode remains read-only if reported. The five known setter names are candidates; only the timer was tested previously on-device. No sensor listener, photo automation or other custom features are included. Local tests mock all five setters, invalid/unsupported/stale requests, backup ordering, readback mismatch and non-awake refusal. Test the actual TV one setting at a time; a timeout or mismatch is not success. The native Art API commands are also described in https://github.com/TheFab21/ha-samsungtv-smart/blob/master/notes/QN55LS03FAFXZA/ART_MODE_DECOMPILED.md (a different model; not proof for this TV).

### On-device verification (2026-12-23)

The 0.7.8 preview installed successfully on the Frame. The user confirmed that native settings could be read and that motion sensitivity 3 → 2 → 3 and sleep timer 5 → 15 → 5 both returned `Change verified by fresh Art API read.` The original settings were restored as part of the test. Brightness, color temperature and automatic brightness writes remain unverified on this TV. Live sensor measurement has not yet been implemented. Do not infer sensor operation from the earlier constant VCONF values.
