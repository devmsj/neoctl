# Neo Desktop 0.1.46

Includes Web 0.1.66 and Core 0.2.85.

- Files dropped anywhere on a session panel go to that panel's session; in a split, each panel takes its own drops, marked with a light wash.
- Split view keeps two panels side by side down to 240 px each, so a window around 1000 px wide no longer stacks them as tabs. Dragging the divider can narrow a panel to 150 px; its controls compact to fit.
- A subagent can open in its own split panel from the agent menu: it shows live and read-only, named after the agent. The agent menu and its icon match the rest of the interface again.
- The desktop window can be resized down to 360 px wide (was 520 px); narrow windows use the phone layout.

The window minimum width and native file-drop routing are part of the desktop application. Updating Web / Core alone does not update them; install this desktop release to receive them.

Windows x64 installer, SHA-256 checksum, source commit, and payload/version manifests are attached to this release.
