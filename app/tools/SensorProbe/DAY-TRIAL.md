# Experimental Art day trial

The opt-in day session has a 12-hour and 24-key ceiling. The two-hour dry run and one-wake modes remain available. A day session permits one guarded attempt per confirmed sleep cycle; no retry if awake state is not confirmed within 30 seconds. A physical power event, loss of a required observer or sensor, expiry, or a failed command stops the session. Start only while Art is awake. Stop before using other power-off mechanisms. The raw light threshold is adjustable and is not a calibrated lux value. Test the dry run and one wake first.

Personal photo restoration is a separate opt-in feature. It uses local personal-gallery selections and a new local configuration, optionally seeding the selection from the previous configuration without altering it. The idle watcher shares fresh native state when available; live Art API operations require a fresh confirmed awake state. Native settings and photo API sessions are mutually excluded. Existing settings controls remain unchanged; photo restoration does not send power commands.

These limits and the integration are experimental; on-device validation is required. Rollback: preceding Standby Fix WGT, using the same widget and signing certificate. Backup: backup/before-v078-art-day-trial.

### Personal Art reconciliation

When enabled, a confirmed native sleep or other foreground state is retained across temporary loss of the state connection. A freshly confirmed awake Art screen then schedules one artwork check after six seconds. Initial enable or unknown-to-awake recovery also permits a bounded reconciliation, throttled to 30 seconds if there is no confirmed sleep/other transition. If the first artwork read is personal, read again four seconds later before deciding no action is needed. No API connection or selection in sleep/unknown; one selection at most per reconciliation and only if the current artwork is a Samsung default. Existing native wake/power behavior is unchanged. Backup: `backup/before-v078-art-photo-reconcile`.

## Root transport recovery trial

A transient root disconnect pauses all native reads and wake commands while the existing authenticated passive remote and sensor streams remain healthy. A power press still stops the day trial; a lost observer or stale sensor stream stops it instead of reconnecting blindly. On return, recheck remote inventory and native state, restart motion dwell, and retain arming only from previously confirmed native Art sleep. An uncertain dispatched wake is not retried. Other foreground apps remain excluded; duration and key caps remain for validation. A device test across actual transport loss is required before considering a permanent mode.

## Sensor stream recovery trial

A sensor transport closure or stale stream pauses wake eligibility while the original passive remote observers continue. Native display reads continue independently, including confirmation of a previously sent key. A new sensor session is authenticated, uses a new generation, and requires fresh inventory and native state before waking. Nonrecoverable malformed/authentication errors, remote loss, a physical power press, uncertain key dispatch, and a bounded unsuccessful retry sequence stop the trial. A previous key is never repeated merely because the sensor stream closed. Duration and key caps remain. Actual recovery needs a device test.

## Wake confirmation across root reconnect

A successful command acknowledgment creates a pending wake confirmation. A subsequent root disconnect preserves that pending confirmation and allows one extension, from 30 to at most 90 seconds from acknowledgment. Existing remote observers must remain connected; no further power command is issued. A fresh native awake reading after inventory validation closes the previous wake cycle and resets the gate. An unacknowledged/uncertain dispatch still ends the trial, as do remote loss, a physical power press, or expiry. Actual device behavior needs testing.

## Physical remote reconnect trial

Loss of a passive remote observer after trial startup invalidates all prior sleep arming and pauses wake decisions. All old observers and the sensor stream are closed. Native reads continue when root is available, but a sleeping/unknown/other state cannot authorize a key or observer rearming. A fresh exact awake Art read permits new passive observers, followed by another exact awake read and the normal stable awake interval. Physical power events from the current observer generation still end the trial. A past key is not repeated; expired pending confirmation clears without authorizing a key. The 12-h/key caps and bounded restart attempts remain. Device testing is required.
