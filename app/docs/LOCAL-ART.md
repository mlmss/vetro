# Local Art Mode preview

## Baseline and rollback

Forked from the tested DNS Guard / local NTP diagnostic branch at
`87bcea9a6a71ec115cd323e0012251d268ab4b16`. Backup branch:
`backup/before-local-art`; working branch: `feature/local-art`.
No changes to main, DNS Guard, local NTP, Samsung firmware, account database,
boot services, sensor settings or power commands. Disable restoration in the
dashboard (saved on the TV); the previous port-8199 package is the rollback
build. Install the same widget ID with the same Apps2Samsung certificate.
No factory reset or Smart Hub reset is necessary or recommended.

## Device observations (December 2026)

- Frame LS03D (2024): local REST API reported Frame support. Secure local
  art websocket on port 8002 connects and announces readiness.
- Native Art Mode started locally while signed in. After ordinary sign-out,
  native Art Mode still starts but the Art menu asks for sign-in.
- Personal gallery remained present: local content list (MY-C0002) returned
  personal images, including their dimensions and matte choices. Local
  select_image with show:true displayed the original personal photo and matte.
- On a manual TV -> Art transition, the firmware selects Samsung stock art.
  show:false did not persist the personal selection across mode changes.
- Event order observed: art_mode_changed(off), art_mode_changed(on),
  image_selected(Samsung stock artwork, is_shown Yes). Browser prototype
  restored a selected personal photograph after the stock image; a few seconds
  of delay remained.
- Read-only get_artmode_settings returned brightness, color temperature,
  motion sensitivity, motion timer and brightness sensor setting. Night mode
  was not returned. Physical sensor behavior is NOT yet verified.
- No personal IDs, photos, IP addresses, account identities or tokens are
  included in repository data.

## Implementation and boundaries

Local Art Mode tab has explicit inspect, show, enable/disable and status
actions. Controller lives in the Vetro Node service, with a fixed loopback
TLS websocket (Samsung self-signed certificate, no external host or account).
The local API is unofficial and firmware-dependent. It validates handshake and
matches request IDs; caps frames/messages at 1 MiB and bounds waits. No
periodic status polling. Opt-in automation stores only a photo ID and enabled
flag in `/opt/usr/home/owner/share/vetro-local-art.json` (atomic write).
It listens after service startup and retries a closed connection after 60s,
without sending power, wake or sensor commands. It restores only once after
a fresh Art Mode on event followed within 10 seconds by a shown Samsung image.
Off/standby/wakeup, an unrelated image selection or timeout cancels that
opportunity. A connection or status report alone does not trigger a write.
The selected image is limited to personal photo IDs. Manual show checks
Art Mode, then checks the personal gallery. No arbitrary API request endpoint.
A write timeout does not prove that the image was not selected.

The existing Vetro access gate applies. Pairing disabled means LAN
clients can use the dashboard, including existing root functions. Do not
expose Vetro to the internet.

## Acceptance and regression

Run app/tests/local-art.test.cjs, app/tests/dns-guard.test.cjs,
app/tests/local-time.test.cjs and verify rendered dashboard JS syntax.
Verify native Art Mode on the TV: inspect personal list and read-only
sensor values, select manually, enable with desired photo, switch TV -> Art,
verify personal image, then disable and repeat. Re-enable, close PC browser,
repeat after cold boot. Check light adaptation; leave room for configured
motion timer; return, and test dark-room night behavior. Verify neither
restoration nor websocket reconnect wakes a sleeping panel or prevents
standby. On any failure disable restoration and revert to prior build if needed.
Physical validation of the integrated service is pending. Local photo upload,
full UI, thumbnails, faster/persistent native selection, night-mode API,
and initial activation from a factory-reset state are not implemented.

## Transport fix 1 (December 2026)

Backup of the first preview: `backup/before-local-art-transport-fix`
(commit `cefb58dacecc7189b578198798406eb5a1b61ce3`).
On the actual device the first preview opened the Art channel but
`get_artmode_status` timed out. A PC connection also temporarily stopped
receiving ready/status messages. A cold boot restored the PC test while
the TV remained signed out; the original Vetro request still timed out.
The TV retained root and already installed apps launched through Vetro's
launcher, whereas the stock Smart Hub prompted for sign-in.

The revised transport uses an IPv4 address assigned to the TV itself,
preferring the dashboard socket's local address when present, otherwise
a local Ethernet/Wi-Fi address; loopback is the fallback. No user-provided
remote destination is accepted or stored. It uses the successful PC
client name and an on-device Origin, waits two seconds after readiness,
uses a 20-second request deadline, and sends a masked WebSocket close
frame before closing the TLS socket. Timeout diagnostics show only the
connection class and bounded protocol event names/match status, not
request identifiers, account information or payloads. These are
hypothesis-driven changes; the precise cause of the original timeout is
not established. No automatic retries of failed manual commands.
No change to the original photo restoration policy or sensor controls.
The actual-device retest is pending.

## Direct host addressing test (December 2026)

On the target TV, the local Art database read-only Recent table showed
that manually choosing a personal photo increments its SelectedOrder, but
a subsequent TV-to-Art transition increments the Samsung default item's
SelectedOrder again. No database or firmware writes were made. The direct
on-TV WebSocket controller was still timing out; PC browser status and
selection worked. The browser connect event enumerated a distinct Art
host client (isHost true). A read-only get_artmode_status request addressed
to that client's dynamic ID rather than the literal 'host' returned on.
The new controller uses the uniquely advertised distinct host ID, never
hardcodes, stores or logs it, and fails closed if missing/invalid/self or
ambiguous. Host disconnect terminates the channel. Diagnostics expose only
host discovery status and event names. No auto retry of a manual request.
The exact reason for the original timeout remains unknown; the direct
host recipient is validated from PC only and must be retested on-device.
Other features, including Fast CEC recovery, DNS and time probe are unchanged.
Backup: backup/before-art-direct-host; integrated test branch:
feature/local-art-direct-host (based on the hardware-tested CEC fast preview).
No factory-reset/account setup solution and no sensor writes.

## Direct host self-filter
The first direct-host preview on the TV returned 'host:ambiguous' on its
own LAN address, whereas the PC saw one host. Hypothesis: the TV's own
client is also marked isHost. Filter the connection's own ID out of the
host candidates before testing uniqueness. The remaining host must be
unique and valid; otherwise fail closed. New reason codes distinguish
self-filter success, no other host, and other-host ambiguity. This is a
hypothesis-driven fix, with simulated validation; real-TV retest pending.
Backup: backup/before-art-host-self-filter. No other features changed.

## Hardware validation of direct host self-filter (2026-12-22)
On the target Frame while signed out of the Samsung account, the owner
confirmed the integrated controller could read native Art Mode status and
both personal photos. Selecting a personal photo displayed it. With
automatic restoration enabled, returning from TV/HDMI to Art Mode showed
the Samsung default for approximately three seconds, then the selected
personal photo. This confirms the restoration after a normal transition;
it does not yet establish cold-boot behavior, browser-closed behavior
independently, sensor/night/sleep behavior or activation after factory
reset. Keep the hardware-tested code revision backed up at
backup/art-host-confirmed-build. No code change in this documentation update.

## Native wake/on-demand transport preview (2026-12-22)
Owner confirmed brightness, night and motion behavior initially appeared
normal, but after a natural sleep/wake the default Samsung image remained.
With a separate PC websocket probe, wake was delayed; closing it and
disabling restoration did not immediately wake the already sleeping TV.
Later the TV did wake; manual disable/reload/show restored the photo.
A controller timeout included unmatched image_selected and art_mode_changed
events after the select request. These are observations, not proof of cause.
The previous controller's wake gate excluded wake events and it kept a
permanent channel open, with manual actions creating another channel.

This preview replaces permanent Art connections with short, serialized
on-demand sessions. When enabled Vetro reads native Art app/source/power
state through the existing root agent every ~2.5 seconds (0.5 seconds for
an observed wake/entry settling window, excluding command/queue time).
Only a confirmed native Art awake state (pm=1) is eligible; pm=3/4/5 while
in Art is standby. Native other->Art awake and Art asleep->awake trigger
a bounded one-shot after 1.5 seconds. Startup with unknown previous state
does not trigger a write. A short ambiguous native state may bridge a
transition (10s max). The state is rechecked before opening any Art socket
and before each API request; a sampled non-awake state cancels the active
session. No Art connection is intentionally held in standby. Sampling is
read-only and there are no wake, power or sensor commands. A race with
native sleep between last check and already dispatched command remains
possible. Deep suspend or missed native states may miss an opportunity.
The native power polling itself still requires hardware validation.
The controller reads get_current_artwork before restoring, selects only
if the current ID is a Samsung default, verifies the requested ID via
read-only API (including after a selection timeout), never repeats a
selection command, and closes the session. Manual inspect/show use the
same serialized on-demand mechanism, and show now requires actual
verification via API rather than just acknowledgment. The API's reported
selection is not proof of visible panel content. Status includes bounded
in-memory event categories/native state, no full payloads or client IDs.
No data or firmware changes. DNS, NTP, CEC untouched. Test normal entry,
natural motion wake, night sleep/wake, and whether the TV remains asleep
without movement. If wake or restoration regresses, disable restoration
and reinstall the hardware-tested backup if needed. Backup:
backup/before-art-native-wake. Host tests use fake native state and API.

## Exact image-selected event confirmation
Native-wake preview detected regular TV-to-Art entry and received a
personal image_selected event, but its later current_artwork queries did
not confirm the selected ID. The owner observed the personal image later.
This does not establish that the earlier event referred to the requested
photo. This revision accepts a native image_selected event only after the
select request, when its content_id exactly matches the requested personal
photo and is_shown is Yes. It may settle the pending select even without a
request_id. A later contradictory shown event invalidates the proof during
the short settle interval; if there is no such proof, the existing
get_current_artwork verification remains. Status distinguishes event
confirmation from current-artwork confirmation; the event reports native
display state, not independent proof of physical panel output. No repeated
selection writes. No change to native polling, power checks, wake detection,
sensors, CEC, DNS or NTP. Hardware sleep/wake issue remains unresolved.
Backup: backup/before-art-image-event-verification.

## Native motion sleep timer control (2026-12-23)
The owner requested changing the native inactivity timer to shorten sensor
tests. The Frame previously reported motion_timer=30 and supported values
off, 5, 15, 30, 60, 120, 240. The UI now lists only supported values read
from get_artmode_settings (intersected with a known allowlist); all other
sensor settings remain read-only. Uses the native set_motion_timer request
with a string value as described in the openHAB Samsung TV binding:
https://v50.openhab.org/addons/bindings/samsungtv/
No synthetic sleep timer, power, wake or sensor sensitivity commands.
Native state must be awake before every API request. Original and most
recent prior timer are backed up atomically on TV before mutation, in
vetro-local-art.json.motion-timer-backup.json next to restoration settings.
Read-back confirms the selected value; on timeout, read-only verification
is attempted once with an additional read if needed, not another write.
An unconfirmed write may have taken effect; user should read before retry.
The saved original can be selected again from the same dropdown. The
automatic restoration logic and CEC/DNS/NTP are unchanged. Simulated
tests cover capability constraints, backup, readback, rollback selection,
timeout and sleeping state. Real hardware test pending. Previous code
backup: backup/before-art-motion-timer.
