# Stable Art Mode photo management checkpoint — 2026-12-27

- Stable branch: `stable/v078-art-photo-management-2026-12-27`
- Exact tested source revision: `29c85e63f6379014888f346d1d329484d6393d01`
- Unsigned WGT: `Vetro-0.7.8-Art-Photo-Management-Port8199.wgt`
- Build workflow run: 52025392793; Source checks: 52025392747; both successful.
- Device-confirmed: local personal photo upload with optional matte at upload time, personal photos list and display, automatic photo restoration, single-photo deletion, and automatic MSF recovery on transition to HDMI 1 followed by Art entry. After installation, the Art host was temporarily unavailable; the MSF recovery reported one termination and the user confirmed that photo access and Art display returned. The user subsequently confirmed successful deletion.
- Product decision: changing mattes of already imported photos is not required. Keep matte selection at upload; do not reintroduce the failed preview or post-import matte controls. The internal experimental matte route remains unchanged in the frozen revision.
- Keep the stable branch at the tested revision; develop future changes on a separate development branch, with a backup before each change. No device addresses, photo identifiers, logs, or personal image data recorded here.
