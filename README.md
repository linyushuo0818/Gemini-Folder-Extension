# Projects & Folders for Gemini™ — Chat Organizer & Prompt Manager

Organize Gemini chats into folders & projects with a `/` Prompt Library, local-first privacy, and optional Google Drive sync.

English | [简体中文](README.zh-CN.md)

## What It Does

Gemini Projects adds project folders to the Gemini sidebar. Group chats by topic, class, client, writing project, or research so you can find related conversations in one place.

The built-in Prompt Library lets you save prompts you use often, then search for and insert them directly in Gemini's message box.

## Screenshots

![Projects sidebar and Prompt Library in Gemini](docs/screenshots/prompt-library.png)

<table>
  <tr>
    <td width="66%" valign="top">
      <img src="docs/screenshots/create-project.png" alt="Create Project modal with icon styles and color palette" />
    </td>
    <td width="34%" valign="top">
      <img src="docs/screenshots/google-drive-sync.png" alt="Projects menu with optional Google Drive sync and local backup" />
    </td>
  </tr>
</table>

## Key Features

- Create project folders in the Gemini sidebar
- Move existing chats into projects (via menu or drag-and-drop)
- Remove chats from a project while keeping them in Gemini
- See when a project chat is missing because it was deleted from Gemini history on another device
- Pick a project icon and choose a multicolor palette or a preset color
- Set each project's icon style to Outline, Solid, or Duotone
- Pin, edit, or delete projects from the project menu. Pinned projects stay at the top after a refresh. Unpin a project to return it to its original position.
- Optionally connect **Google Drive** from the Projects header menu to sync projects, project chat assignments, and prompts across devices and browsers (Chrome, Edge, Brave, Aside, Arc, etc.) via your private Google Drive app data folder (`appDataFolder`). Off by default — leave disconnected to keep everything strictly local on your device.
- Back up and restore projects and prompts as a local JSON file
- Save, search, edit, and reuse prompts in the Prompt Library
- Local-first storage: all data is stored in your browser's local storage by default

## Google Drive Sync & Backup

Google Drive Sync is **off by default** — you can use the extension strictly locally with zero network requests.

### How to Enable Cross-Browser Sync

1. Click the **`⋮`** button next to **Projects** in the Gemini sidebar.
2. Click **Google Drive · Connect** and sign in with your Google account.
3. Repeat on each browser or device you want to keep in sync (Chrome, Edge, Brave, Aside, Arc, etc.).

### How Sync & Backup Work

- **What syncs**: Projects, project chat assignments, and prompts sync through a single hidden file (`gemini-projects-sync-v1.json`) in your Google Drive `appDataFolder`. The extension never sees or accesses your regular Drive files.
- **When it syncs**: Local edits upload right away; open tabs check for remote updates roughly every 15 seconds (and when returning to the tab or reconnecting online), or immediately when you click **Sync now**.
- **Disconnect anytime**: Disconnecting clears local OAuth credentials and pauses sync without deleting your local or Google Drive data.
- **Local Backup & Restore**: **Backup** downloads a local JSON file to your computer (never containing auth tokens). **Restore** validates and imports a local JSON file; if Google Drive is connected, the restored snapshot automatically syncs to Drive and your other connected devices.

## Install

### Chrome Web Store (Recommended)

Install directly from the [Chrome Web Store](https://chromewebstore.google.com/detail/projects-for-gemini-proje/okjjhdoncledadkchbbbcddpopbbgbic).

### Manual Installation (GitHub Releases)

Download the latest available ZIP from [GitHub Releases](https://github.com/linyushuo0818/Gemini-Folder-Extension/releases/latest), or build a ZIP from source using the steps below.

1. Download the ZIP from GitHub Releases.
2. Extract it to a local folder.
3. Open `chrome://extensions`.
4. Turn on **Developer mode**.
5. Click **Load unpacked**.
6. Select the extracted folder containing `manifest.json`.

Gemini Projects is built for Chrome and other Chromium-based browsers.

## Privacy

- Projects and prompts are stored locally in your browser's extension storage (`chrome.storage.local`) by default, with zero network requests unless you opt in to Google Drive Sync.
- **Google Drive Sync** (optional, off by default) uses Google OAuth (`chrome.identity.launchWebAuthFlow`) with the narrow `drive.appdata` scope to store a single sync file (`gemini-projects-sync-v1.json`) inside your private, hidden Google Drive `appDataFolder`. When connected, the extension reads your Google account email from Google Drive's `about` endpoint (using the same `drive.appdata` scope, with no extra permissions), stores it locally in `gp_drive_auth_v1`, and passes it directly to Google's OAuth endpoint (`accounts.google.com`) as `login_hint` during silent token renewal for multi-account reliability; it is never sent to any third-party server or written to Drive sync data or exported backups. The extension cannot see or access your regular Google Drive files, and disconnecting Google Drive clears the local auth token and `login_hint` without deleting your local or Drive data.
- Unassigned chat history, sidebar collapse preferences, prompt usage statistics, and Google Drive auth tokens/metadata are never included in Google Drive sync payloads. Local JSON backups export your local Projects and Prompts data (including local preferences and prompt usage statistics), while strictly excluding auth tokens and sync metadata.
- No third-party backend is used; when Google Drive Sync is connected, the extension communicates directly between your browser and Google's APIs.
- The extension's use and transfer to any other app of information received from Google APIs will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements. Google's policies also govern your Google Drive storage and Gemini account activity.

## Build and Package

Run `npm ci`, `npm run lint`, and `npm run package:github` to build a ZIP for manual `Load unpacked` installation (retaining the pinned public extension `key` required for the configured Google Drive OAuth redirect URI), or `npm run package:store` for Chrome Web Store / Edge Add-ons submissions (which strips `key`). Packaging uses Node.js and the system `zip` utility on macOS and Linux, or PowerShell on Windows. The ZIP allowlists only the runtime files and `_locales` translations referenced by the manifest, verifies the final archive entry list, scans text/JSON/PNG metadata for common accidental leaks (local home paths, emails, private keys, tokens, and `sourceMappingURL`), and excludes source maps, dotfiles, and development notes. Generated files stay in `release/`, outside version control.

## Changelog

### v3.0.1

- Added Chrome Web Store multi-language extension metadata (`_locales/`) across 9 locales (`en`, `zh_CN`, `zh_TW`, `pt_BR`, `de`, `ko`, `ja`, `vi`, `it`) with updated **Projects & Folders for Gemini™** naming and summary.
- Hardened store and GitHub release packaging with `_locales/` validation, clean staging resets, exact ZIP entry verification, and automated leak sanitization checks across scripts, JSON, and PNG metadata.
- Clarified privacy documentation for Google Drive Sync `login_hint` silent token renewal and manual source-build instructions.

### v3.0.0

- Added optional **Google Drive Sync** (`appDataFolder`) for cross-device and cross-browser syncing of Projects, project chat assignments, and the Prompt Library across Chrome, Edge, Brave, Aside, Arc, and other Chromium browsers (pure local-only by default).
- Unified Google Drive controls (Connect, Sync now, Reconnect, Disconnect), inline `?` help guide, and local Backup / Restore into the Projects header `⋮` menu.
- Hardened multi-device sync reliability: per-entity conflict merging with 30-day tombstones, deterministic default prompt IDs with automatic duplicate cleanup, multi-account silent token renewal with account verification, non-blocking local cold start, request timeouts, transient retry, and offline backoff recovery.
- Upgraded local Backup Restore to write atomically and propagate cleanly to connected Google Drive devices.
- Fixed Gemini's native chat menu remaining open after clicking a destination inside **Move to Project**.

### v2.0.11

- Replaced the Outline and Solid project icon sets with Kubai Icons (`icons-line/` at stroke width `1.75`) so Outline, Solid, and Duotone icons share one consistent visual language.
- Unified extension UI control icons (Prompt Library entry and editor actions, sidebar and chat menus, backup/restore controls, and response folding toggle) with Kubai Icons.
- Added per-instance SVG mask and clip-path IDs across all Kubai icons to prevent cross-icon rendering conflicts, and updated third-party notices and credits.

### v2.0.10

- Unified pill curvature and concentric outer corner radii across project dialogs, the Prompt Library, prompt editors, and context menus.
- Replaced harsh focus and selection outlines with subtle luminance and tonal surface states across inputs, color swatches, icon tiles, and the icon style switcher.
- Polished micro-interactions: smoother cross-fade when returning from the prompt editor to the Prompt Library, `Enter` and `Cmd/Ctrl+Enter` keyboard flow in the prompt editor, subtle list scroll fade, project chat counts on sidebar rows, and an animated chevron toggle for response folding.

### v2.0.9

- Added Duotone icons and let each project save its own icon style.
- Made the multicolor palette the default for new projects. Preset colors are still available.

### v2.0.8

- Added Outline and Solid icons. The selection ring now matches the chosen color swatch.
- Added drag-and-drop for chats and improved keyboard navigation in project menus.
- Updated Prompt Library shortcuts and preserved drafts and active selections when inserting a prompt.
- Improved syncing across tabs and added full validation before restoring a backup.

### v2.0.6

- Fixed the Prompt Library button appearing in Gemini's Chat / Task switch on initial load. The extension now looks for **Upload & tools** and skips the mode switch.
- Updated the Prompt Library and its editor with neutral light and dark surfaces, consistent serif headings, larger concentric corner radii, and even spacing around controls. Added full two-line previews, a dedicated **New Prompt** button, clearer keyboard focus, and save feedback. Project and prompt dialogs now share the same heading style.
- Gave the Prompt Library button a circular hover state that follows Gemini's theme, and added a subtle background and border to the edit button.
- Kept the picker within the viewport when search results or window dimensions change.

### v2.0.4

- Saved pinned projects across sessions and added icons to the compact project menu.
- Sized chat menus and project destination lists to fit their labels. Long lists scroll within the viewport.
- Fixed a loop where folding responses repeatedly updated the page while idle.

### v2.0.3

- Renamed the extension to `Gemini Folders — Projects & Prompt Library`.
- Used the same Conversation Index icon in the Chrome toolbar, on the extensions page, and in the store listing.

### v2.0.2

- Fixed sidebar jitter when the Projects panel was inserted outside Gemini's main navigation.
- Updated chat history detection for Gemini's Chat and Spark sidebars.
- Kept Projects visible when Recents is collapsed or the account has no chat history.
- Fixed Projects disappearing when switching from Spark back to Chat.
- Fixed duplicate response-fold buttons and project and chat menus that closed as soon as they opened.

### v2.0.1

- Limited website access to Gemini to meet Chrome Web Store requirements.
- Removed permissions for ChatGPT and its legacy domain from the extension manifest.

### v2.0.0

- Restored Projects after the Gemini sidebar update.
- Made it easier to choose icons and colors in the **New Project** dialog.
- Improved how projects handle chats deleted from Gemini history on another device.
- Marked missing chats so the rest of the project list stays intact.
- Improved menus for moving, removing, editing, and deleting projects or chats.
- Added controls for backing up and restoring local data.
- Refined the Prompt Library layout and controls.

## About

Gemini Projects is an independent, unofficial extension.

## Credits

Kubai (@kubai087) provides the Outline, Solid, Duotone, and UI control icons through Kubai Icons under the MIT License. [Website](https://icons.kubai.design/) · [GitHub](https://github.com/kubai087/kubai-icons) · [Third-party notices](THIRD_PARTY_NOTICES.md)
