# Projects & Folders for Gemini™ — Chat Organizer & Prompt Manager

Organize Gemini chats into folders & projects with a `/` Prompt Library, local-first privacy, and optional Google Drive sync.

## What It Does

Gemini Projects adds project folders to the Gemini sidebar. Group chats by topic, class, client, writing project, or research so you can find related conversations in one place.

The built-in Prompt Library lets you save prompts you use often, then search for and insert them directly in Gemini's message box.

## Screenshots

![Projects sidebar and Prompt Library in Gemini](docs/screenshots/prompt-library.png)

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/create-project.png" alt="Create Project modal with icon styles and color palette" />
    </td>
    <td width="50%">
      <img src="docs/screenshots/google-drive-sync.png" alt="Projects menu with optional Google Drive sync and local backup" />
    </td>
  </tr>
</table>

## Key Features

- Choose **New Project** for your first folder. After that, use **+** next to **Projects**, even when the list is collapsed. Hover over **+** or focus it with the keyboard to see **New Project**.
- Enter a name and optionally choose a color, style, and icon. Press Enter or use the checkmark at the bottom right to save. **Cancel** is at the bottom left.
- Collapsed projects show their chat counts. Expand a project to load its chats, newest first. The current chat is highlighted in the project color.
- Move existing chats into projects (via menu or drag-and-drop)
- Remove chats from a project while keeping them in Gemini
- Pick a project icon and choose a multicolor palette or a preset color
- Open the color or style selector to choose a swatch or icon style (`Outline`, `Solid`, or `Duotone`). Press Esc to dismiss an open selector without closing the dialog.
- Pin, edit, or delete projects from the project menu. Pinned projects appear first with a filled pin icon in both the sidebar and the **Move to Project** menus. Unpin a project to return it to its original position.
- Drag and drop projects to reorder them within the pinned or unpinned list; unpinning a project still returns it to its original unpinned position.
- Optionally connect **Google Drive** from the Projects header menu to sync projects, project chat assignments, and prompts across devices and browsers (Chrome, Edge, Brave, Aside, Arc, etc.) via your private Google Drive app data folder (`appDataFolder`). Off by default — leave disconnected to keep everything strictly local on your device.
- Back up and restore projects and prompts as a local JSON file
- Open the Prompt Library from the message box. It opens below the composer when space permits and above it near the bottom of the page. Start typing or select the magnifying glass to expand the floating liquid-glass search bar. Use **×** or **Esc** to clear and collapse the search field back to its icon, and press **Esc** again to close the picker. Select **+** to create a prompt or the pencil on a row to edit it. Use **↑/↓** to navigate and **Enter** to insert. **Ctrl+Enter** (**⌘+Enter** on Mac) inserts a prompt and keeps the picker open.
- Automatic per-Google-account isolation: projects, chat assignments, prompts, response fold states, and optional Google Drive sync are scoped per signed-in Google account
- Local-first storage: all data is stored in your browser's local storage by default

## Google Drive Sync & Backup

Google Drive Sync is **off by default** — you can use the extension strictly locally with zero network requests.

Sync status updates in place while the Projects menu is open. Click **?** next to Google Drive to show or hide sync details. The menu stays in place. Scroll inside it to reach the remaining options on smaller screens.

### How to Enable Cross-Browser Sync

1. Click the **`⋮`** button next to **Projects** in the Gemini sidebar.
2. Click **Google Drive · Connect** and sign in with your Google account.
3. Repeat on each browser or device you want to keep in sync (Chrome, Edge, Brave, Aside, Arc, etc.).

### How Sync & Backup Work

- **Automatic per-account isolation & upgrade**: Projects, project chat assignments, prompts, response fold states, and Google Drive sync are automatically isolated per signed-in Google account. When upgrading from an earlier single-bucket release, existing local data is automatically claimed once by the first confirmed Google account.
- **What syncs**: Projects, project chat assignments, and prompts sync through a single hidden file (`gemini-projects-sync-account-v1.json`) in your Google Drive `appDataFolder`. Drive authorization is verified against the active Gemini account before connecting. If an older `gemini-projects-sync-v1.json` file exists in that same Google Drive account on first connect, the extension asks whether to copy it or connect without copying. The extension never sees or accesses your regular Drive files.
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

- Projects and prompts are stored locally in your browser's extension storage (`chrome.storage.local`) by default, scoped per signed-in Google account using a device-local random key, with zero network requests unless you opt in to Google Drive Sync.
- **Google Drive Sync** (optional, off by default) uses Google OAuth (`chrome.identity.launchWebAuthFlow`) with the narrow `drive.appdata` scope to store a single sync file (`gemini-projects-sync-account-v1.json`) inside your private, hidden Google Drive `appDataFolder`. When connected, the extension reads your Google account email from Google Drive's `about` endpoint (using the same `drive.appdata` scope, with no extra permissions) to verify it matches the active Gemini account, stores it locally in the account's extension auth storage, and passes it directly to Google's OAuth endpoint (`accounts.google.com`) as `login_hint` during silent token renewal for multi-account reliability; it is never sent to any third-party server or written to Drive sync data, exported backups, or page `localStorage`/`sessionStorage`. The extension cannot see or access your regular Google Drive files, and disconnecting Google Drive clears the local auth token and `login_hint` without deleting your local or Drive data.
- Unassigned chat history, sidebar collapse preferences, prompt usage statistics, and Google Drive auth tokens/metadata are never included in Google Drive sync payloads. Local JSON backups export your local Projects and Prompts data (including local preferences and prompt usage statistics), while strictly excluding auth tokens and sync metadata.
- In-app review prompt state (`gp_review_prompt_v1`) stays in local browser storage and is excluded from Google Drive sync and exported backups.
- No third-party backend is used; when Google Drive Sync is connected, the extension communicates directly between your browser and Google's APIs.
- The extension's use and transfer to any other app of information received from Google APIs will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements. Google's policies also govern your Google Drive storage and Gemini account activity.

## Build and Package

Run `npm ci`, `npm run lint`, and `npm run package:github` to build a ZIP for manual `Load unpacked` installation (retaining the pinned public extension `key` required for the configured Google Drive OAuth redirect URI), or `npm run package:store` for Chrome Web Store / Edge Add-ons submissions (which strips `key`). Packaging uses Node.js and the system `zip` utility on macOS and Linux, or PowerShell on Windows. The ZIP allowlists only the runtime files and `_locales` translations referenced by the manifest, verifies the final archive entry list, scans text/JSON/PNG metadata for common accidental leaks (local home paths, emails, private keys, tokens, and `sourceMappingURL`), and excludes source maps, dotfiles, and development notes. Generated files stay in `release/`, outside version control.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) or [GitHub Releases](https://github.com/linyushuo0818/Gemini-Folder-Extension/releases) for full version history.

## About

Gemini Projects is an independent, unofficial extension.

## Credits

- Kubai (@kubai087) provides the Outline, Solid, Duotone, and UI control icons through Kubai Icons under the MIT License. [Website](https://icons.kubai.design/) · [GitHub](https://github.com/kubai087/kubai-icons)
- Bilal Abdullah Gürşen (@bilalgursen) provides the WebGL2 liquid-glass refraction engine and shaders adapted for the Prompt Library under the MIT License. [Docs](https://liquidglass.onemorethink.dev/docs) · [GitHub](https://github.com/bilalgursen/liquid-glass)
- See [Third-party notices](THIRD_PARTY_NOTICES.md) for full license texts.
