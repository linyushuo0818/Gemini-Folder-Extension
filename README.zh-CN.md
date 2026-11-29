# Projects & Folders for Gemini™ — 文件夹分组与提示词管理

为 Gemini 侧边栏添加项目文件夹与 `/` 提示词库，本地优先隐私存储，支持可选 Google Drive 跨浏览器同步。

[English](README.md) | 简体中文

## 它是做什么的

Gemini Projects 可以在 Gemini 侧边栏里添加本地项目文件夹，帮你把不同主题、课程、客户、写作、研究或长期任务相关的聊天整理到一起，不用一直在一长串历史记录里找。

它还带有一个本地 Prompt Library，可以保存常用提示词，并在 Gemini 输入框中快速搜索和插入。

## 界面预览

![Gemini 侧边栏项目文件夹与提示词库](docs/screenshots/prompt-library.png)

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/create-project.png" alt="新建项目弹窗（图标风格与配色选择）" />
    </td>
    <td width="50%">
      <img src="docs/screenshots/google-drive-sync.png" alt="Projects 菜单中的可选 Google Drive 同步与本地备份" />
    </td>
  </tr>
</table>

## 主要功能

- 在 Gemini 侧边栏创建项目文件夹（Projects）
- 把已有聊天移动到 Project 中（支持菜单与拖拽整理）
- 从 Project 中移除聊天，但不删除原始 Gemini 聊天
- 当某个 Project 聊天已在手机或其他设备上从 Gemini 历史记录中删除时，会显示缺失状态
- 为 Project 选择图标，使用多彩配色或预设色
- 为每个项目单独选择线条（Outline）、实心（Solid）或双色（Duotone）图标
- 在紧凑的 Project 菜单中置顶、编辑或删除项目；置顶项目刷新后仍排在前面，取消置顶后恢复原来的排序位置
- 支持在 Projects 标题栏菜单中按需连接 **Google Drive**，在多设备与不同浏览器（Chrome、Edge、Brave、Aside、Arc 等）间同步 Projects、已归属聊天与 Prompt Library；数据仅保存在你的 Google Drive 隐藏应用数据目录（`appDataFolder`）。默认关闭，不连接即纯本地使用
- 备份和恢复本地 Projects 与提示词 JSON 文件
- 保存、搜索、编辑和复用常用提示词
- 本地优先存储：所有数据默认仅保存在浏览器本地

## Google Drive 同步与备份说明

Google Drive 同步**默认关闭**——如果不连接，扩展完全纯本地运行，不会发起任何同步网络请求。

### 如何开启跨浏览器同步

1. 在 Gemini 侧边栏 **Projects** 标题右侧点击 **`⋮`** 按钮。
2. 点击 **Google Drive · Connect** 并登录你的 Google 账号完成授权。
3. 在其他需要同步的电脑或浏览器（Chrome、Edge、Brave、Aside、Arc 等）上同样点击连接同一 Google 账号即可互通。

### 同步与本地备份机制

- **同步范围**：Projects、已归属聊天和 Prompt Library 通过你 Google Drive 隐藏应用数据目录（`appDataFolder`）中的单个文件 `gemini-projects-sync-v1.json` 同步；扩展无法看到或访问你的普通网盘文件。
- **同步时机**：本地编辑会立即同步；前台打开 Gemini 时约每 15 秒自动轻量检查远端变化（切回标签页或断网重连也会自动触发），也可随时点 **Sync now** 立即同步。
- **随时断开**：点击 **Disconnect** 会清除本地授权令牌并停止同步，不会删除本地或 Google Drive 里的已有数据。
- **本地 Backup / Restore**：**Backup** 会将本地数据导出为电脑上的 `.json` 文件（不包含任何授权令牌）；**Restore** 从本地 `.json` 校验恢复，若当前已连接 Google Drive，恢复结果会自动同步覆盖到云端及其他已连接设备。

## 安装

### Chrome 应用商店（推荐）

直接前往 [Chrome Web Store](https://chromewebstore.google.com/detail/projects-for-gemini-proje/okjjhdoncledadkchbbbcddpopbbgbic) 一键安装。

### 手动安装（GitHub Releases）

已发布的最新版 ZIP 可在 [GitHub Releases](https://github.com/linyushuo0818/Gemini-Folder-Extension/releases/latest) 下载。如需安装当前源码版本，请按下文步骤构建 ZIP。

1. 从 Releases 下载 zip 文件。
2. 解压到本地文件夹。
3. 打开 `chrome://extensions`。
4. 开启 `Developer mode`。
5. 点击 `Load unpacked`。
6. 选择解压后包含 `manifest.json` 的文件夹。

Gemini Projects 主要面向 Chrome 和 Chromium 内核浏览器。

## 隐私

- Projects 和提示词默认仅保存在浏览器本地扩展存储（`chrome.storage.local`）中；未连接 Google Drive 时不会发起任何云同步网络请求。
- 可选的 **Google Drive 同步**（默认关闭，需手动授权）仅请求最小权限范围 `drive.appdata`，通过 Google OAuth 将单个同步文件（`gemini-projects-sync-v1.json`）保存在你自己的 Google Drive 隐藏应用数据目录（`appDataFolder`）中。连接时，扩展会通过同一 `drive.appdata` 权限下的 Google Drive `about` 接口读取你的 Google 账号邮箱（不请求额外权限），保存在本地 `gp_drive_auth_v1` 中，并仅在静默续签时将其作为 `login_hint` 直接发送给 Google 官方 OAuth 端点（`accounts.google.com`），以保证多账号环境下的静默续签可靠性；该邮箱绝不会发送给第三方服务器，也不会写入 Drive 同步数据或导出备份。扩展无法访问你的普通网盘文件，断开连接会清除本地授权令牌和 `login_hint`，不会删除本地或云端数据。
- 未归属的普通聊天记录、侧边栏折叠状态、提示词使用统计以及 Google Drive 授权令牌与同步元数据均不会写入 **Google Drive 同步**内容；本地 JSON 备份会导出本地 Projects 与 Prompts 数据（包含本地偏好设置与使用统计），同时严格排除授权令牌和同步元数据。
- 扩展不连接任何第三方后端服务；启用 Google Drive 同步时数据直接在你的浏览器与 Google 官方接口间传输。
- 扩展对从 Google API 接收信息的使用与传输遵守《[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy)》（包括 Limited Use 有限使用要求）；Google Drive 存储与 Gemini 网站上的账号行为均以 Google 的相关政策为准。

## 构建与打包

依次运行 `npm ci`、`npm run lint`，再根据用途选择打包命令：手动解压加载（`Load unpacked`）请运行 `npm run package:github`（保留固定公钥 `key` 以匹配已配置的 Google Drive OAuth 重定向 ID）；上传 Chrome Web Store / Edge 商店请运行 `npm run package:store`（自动剔除 `key`）。打包使用 Node.js，macOS/Linux 需要系统 `zip` 工具，Windows 使用 PowerShell。发布 ZIP 仅包含清单引用的运行脚本、图标与 `_locales` 多语言文件，会核验最终归档条目清单并对文本/JSON/PNG 元数据执行常见隐私模式扫描（拦截本地路径、邮箱、私钥、常见密钥前缀与 `sourceMappingURL`），排除 source map、隐藏文件与开发笔记。生成文件保存在 `release/`，不提交到源码仓库。

## 更新日志

完整版本记录请查看 [CHANGELOG.md](CHANGELOG.md) 或 [GitHub Releases](https://github.com/linyushuo0818/Gemini-Folder-Extension/releases)。

## 说明

Gemini Projects 是非官方扩展，与 Google 或 Gemini 官方无关。

## 致谢

线条、实心、双色项目图标以及界面控件图标均来自 Kubai（@kubai087）的 Kubai Icons，采用 MIT 许可。[官网](https://icons.kubai.design/) · [GitHub](https://github.com/kubai087/kubai-icons) · [第三方许可](THIRD_PARTY_NOTICES.md)
