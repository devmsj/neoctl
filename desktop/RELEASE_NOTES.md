# Neo Desktop 0.1.47

Includes Web 0.1.66 and Core 0.2.85. Desktop 0.1.44 to 0.1.46 were not published (their release checks stopped on test-environment issues); this release carries their changes.

- Split view in the chat area: open sessions side by side, drag them between panels, resize, maximize and close; closing a panel keeps its unsent drafts.
- Files dropped anywhere on a session panel go to that panel's session; in a split, each panel takes its own drops, marked with a light wash.
- Two panels stay side by side down to 240 px each, so a window around 1000 px wide no longer stacks them as tabs. Dragging the divider can narrow a panel to 150 px; its controls compact to fit.
- A subagent can open in its own split panel from the agent menu: it shows live and read-only, named after the agent. The agent menu and its icon match the rest of the interface again.
- Session flags, a phone session drawer, settings and the session manager as a centred dialog, and a calmer session list.
- The desktop window can be resized down to 360 px wide (was 520 px); narrow windows use the phone layout.
- Plugin players and other embedded frames no longer show the desktop window controls, app menu or title-bar inset.
- The title-bar light/dark entry shows the current mode ("当前：日间 / 夜间 / 跟随系统") with its icon; a click still moves to the next.

The window minimum width, native file-drop routing and title-bar fixes are part of the desktop application. Updating Web / Core alone does not update them; install this desktop release to receive them.

Windows x64 installer, SHA-256 checksum, source commit, and payload/version manifests are attached to this release.
