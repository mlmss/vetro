# Vetro UI tile (0.7.8 local fork)

## Purpose

The Vetro UI (`vetrotvapp.app`) can be launched directly without opening Samsung Home. The launcher catalog previously filtered all Vetro app IDs, preventing the owner from adding it. The direct application launch was confirmed on the target television before this change.

## Changes and behavior

- The catalog offers only the exact, installed, enabled UI ID in All apps, regardless of Samsung's featured/hidden status. It never offers `vetrotvapp.svc` or another Vetro component.
- The stock row and existing custom order are not changed automatically. Add Vetro with Vetro UI → Launcher → Row → Add tile → Apps, then save the row. The existing user-controlled hide/remove/reorder operations apply normally.
- A verified package or registry icon is used if available; otherwise the standard launcher fallback is used. A custom icon can be selected in the row editor.
- No changes to the Samsung login, its databases, root agent, DNS filters, Art Mode, CEC, or launcher binary.

## Verification

`node app/tests/dock-catalog.test.cjs` covers the new UI-only entry, pinning, hidden state, missing/disabled state, and the original catalog regressions. Real-device verification after installation is still required: filter the Add tile list for Vetro, add it, open it with the remote, then return to HDMI/Art and check existing functions.

## Backup and rollback

The previous working source is retained at `backup/v078-before-vetro-launcher-tile-20261228` (commit `b91929be1c339f04c6df77509c5dce9966dbfc6d`). The prior WGT is `Vetro-0.7.8-Native-DNS-Systemd-Watch-Port8199.wgt`. No private TV logs, addresses, or account details are stored in the repository. If necessary, remove the Vetro row tile, or reinstall the prior package with Apps2Samsung. Do not uninstall Vetro or erase its configuration to revert this change.
