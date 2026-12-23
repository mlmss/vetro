# Experimental native sensor probe

Based on the successfully tested 0.7.8 Art settings branch. This adds an optional one-shot .NET 6 helper, not a background service. It uses the Tizen C sensor API as declared by [Samsung TizenFX](https://github.com/Samsung/TizenFX/blob/b7cf7efd6d1cceafec31ff9798692e52b2d4622f/src/Tizen.Sensor/Interop/Interop.Sensor.cs) and the all-sensors enum in [SensorEnumerations.cs](https://github.com/Samsung/TizenFX/blob/b7cf7efd6d1cceafec31ff9798692e52b2d4622f/src/Tizen.Sensor/Tizen.Sensor/SensorEnumerations.cs).

1. Quick settings → Experimental → Live sensor diagnostics → List sensors. No listener is started. The returned indices and type IDs are local to the inventory. No sensor is assumed to be the Frame motion sensor merely because a name matches.
2. Select a plausible motion/light sensor. Confirm a single 30-second test. A listener is started, raw events captured with a bounded buffer, then stopped, unset and destroyed. The root command times out independently. The root command queue may be occupied during the test.
3. Results include raw values and cleanup return codes, not inferred presence or lux. A zero event count does not prove no motion. If cleanup is nonzero, stop testing. Repeat normal sleep/wake without a listener to assess any impact.
4. No automatic retry, sensor attribute writes, raw device access, forced wake or permanent modifications. Normal Art settings behavior remains unchanged.

The optional helper must be built and packaged before the endpoint is usable. The dedicated GitHub Actions workflow builds on this feature branch and uploads the unsigned WGT for the usual Apps2Samsung signing/install procedure. The helper is an experimental ABI match, not yet validated on the television. A platform refusal or missing sensor must be reported rather than bypassed. Native settings writes are already separately tested; do not merge additional DNS/CEC/photo automation into this branch.

Rollback: use the previously tested 0.7.8 Native Art Settings package; no factory reset or uninstall. Backup branch: backup/before-live-sensor-diagnostics.

## On-device trial (2026-12-23)

The preview installed successfully. With the visible screen black, red standby LED off and no native wake after movement, metadata enumeration returned six sensors. The physical-motion candidate was `MOTION_RF`, type 1281, index 4. In the first opt-in 30-second test the raw value was 0 from 0.18 through 10.41 seconds, then 1 from 11.00 through 29.72 seconds during the requested movement period. Accuracy was reported as 2 for all samples; no invalid or dropped events. Stop/unset/destroy all returned 0. Thus the hardware and native listener can report movement while the display is black. This does not establish whether the Samsung Art app had its own listener enabled beforehand, nor whether the additional listener changes wake behavior; native wake outcome during this test is still to be confirmed. Other sensor types remain uninterpreted.
