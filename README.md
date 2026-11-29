# Projects & Folders for Gemini™ — Chat Organizer & Prompt Manager

Organize Gemini chats into folders & projects with a `/` Prompt Library, local-first privacy, and optional Google Drive sync.

<details>
<summary>简体中文说明（点击原地展开）</summary>

<br />

为 Gemini 侧边栏添加项目文件夹与 `/` 提示词库，本地优先隐私存储，支持可选 Google Drive 跨浏览器同步。

### 它是做什么的

Gemini Projects 可以在 Gemini 侧边栏里添加本地项目文件夹，帮你把不同主题、课程、客户、写作、研究或长期任务相关的聊天整理到一起，不用一直在一长串历史记录里找。内置的 Prompt Library 支持保存常用提示词，并在 Gemini 输入框中通过 `/` 或 `Alt+/`（`⌥/`）快速搜索和插入。

### 主要功能

- 在 Gemini 侧边栏创建项目文件夹（Projects），支持置顶、编辑、删除与对话计数
- 通过原生聊天菜单或拖拽把对话归类到项目中；从项目移除不会删除 Gemini 原对话
- 自动标记已在手机或其他设备从 Gemini 历史记录中删除的对话（`Missing`）
- 30 款图标，每个项目可独立选择线条（Outline）、实心（Solid）或双色（Duotone）风格及多彩/预设配色
- 内置 `/` 提示词库：搜索、编辑、插入时保留现有草稿与选区，支持 `{{placeholder}}` 自动选中
- 一键折叠长回复，浏览长对话更清爽
- **本地优先存储**：默认纯本地运行，无第三方后端；支持本地 JSON 一键备份与校验恢复
- **可选 Google Drive 同步**：点击 Projects 标题栏 `⋮` 菜单按需连接，仅使用隐藏应用目录（`appDataFolder` / `drive.appdata`），在 Chrome、Edge、Brave、Aside、Arc 等 Chromium 浏览器间同步 Projects、已归属聊天与提示词库

### 安装方式

- **Chrome 应用商店（推荐）**：直接前往 [Chrome Web Store](https://chromewebstore.google.com/detail/projects-for-gemini-proje/okjjhdoncledadkchbbbcddpopbbgbic) 一键安装。
- **手动安装（GitHub Releases）**：前往 [GitHub Releases](https://github.com/linyushuo0818/Gemini-Folder-Extension/releases/latest) 下载最新版 ZIP 并解压，打开 `chrome://extensions` 开启开发者模式后点击「加载已解压的扩展程序」选择解压目录。

### 隐私说明

- 所有项目和提示词默认仅保存在浏览器本地（`chrome.storage.local`），未连接 Google Drive 时不发起任何同步网络请求，不经过任何第三方服务器。
- 可选的 Google Drive 同步仅请求 `drive.appdata` 权限，在你的 Google Drive 隐藏目录中读写单个文件 `gemini-projects-sync-v1.json`，无法访问你的普通网盘文件；连接时会在本地缓存你的 Google 账号邮箱，并仅在静默续签时作为 `login_hint` 直接发送给 Google 官方 OAuth 端点（`accounts.google.com`），绝不写入同步文件或备份。随时可点击 Disconnect 断开，不删除本地或云端数据。

完整中文文档也可单独查看 [README.zh-CN.md](README.zh-CN.md) · 版本更新日志见 [CHANGELOG.md](CHANGELOG.md)。

</details>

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

See [CHANGELOG.md](CHANGELOG.md) or [GitHub Releases](https://github.com/linyushuo0818/Gemini-Folder-Extension/releases) for full version history.

## About

Gemini Projects is an independent, unofficial extension.

## Credits

Kubai (@kubai087) provides the Outline, Solid, Duotone, and UI control icons through Kubai Icons under the MIT License. [Website](https://icons.kubai.design/) · [GitHub](https://github.com/kubai087/kubai-icons) · [Third-party notices](THIRD_PARTY_NOTICES.md)
