# Changelog

All notable changes to **Projects & Folders for Gemini™** are documented here. See [GitHub Releases](https://github.com/linyushuo0818/Gemini-Folder-Extension/releases) for downloadable packages.

## v3.3.1

- **WebGL2 liquid-glass floating controls**: Added a local-only WebGL2 refraction and spring-squish layer (adapted from MIT-licensed `bilalgursen/liquid-glass` with zero remote fetches, automatic CSS fallback, `prefers-reduced-transparency` / `prefers-reduced-motion` support, and zero idle GPU work when closed) to the Prompt Library floating search bar and `+` button as well as action controls in the Create/Edit Project and New/Edit Prompt dialogs.
- **Neutral UI & concentric corner geometry**: Replaced warm-tinted modal surfaces with pure neutral light and dark themes across dialogs and menus, aligned outer panel and modal radii strictly with nested controls (`27px` concentric Prompt Library corners and `36px` concentric modal corners), removed modal footer divider lines for floating controls, and unified enabled circular confirm buttons on liquid blue (`#3187f8` / `#3b8eff`) matching the settings toggle switches.
- **Prompt Library & Project modal refinements**: Kept the Prompt Library search bar always open (with `Esc` clearing the query before closing) and preferred opening below the composer when space permits; simplified input placeholders and removed redundant close `×` buttons; switched the Project icon style selector to a compact text-only dropdown (`Outline` / `Solid` / `Duotone`); removed the outer hairline around selected icon tiles; centered toggle switch knobs in the Projects menu; and upgraded pinned project indicators to a filled pin icon with project-tinted active chat highlights.

## v3.3.0

- **Automatic per-account isolation** (#2, #3): Projects, chat assignments, prompts, response fold states, and Google Drive sync now isolate automatically per signed-in Google account with zero extra mode switches or UI clutter. Local data uses device-local HMAC-scoped keys, Google Drive sync uses a dedicated per-account `gemini-projects-sync-account-v1.json` file with fail-closed account verification, and existing users' local data (including pending deletion tombstones) is claimed automatically on first account confirmation with a one-time Shadow DOM migration prompt if legacy Google Drive sync data is found.
- **Drag-and-drop folder reordering** (#4): Drag project rows directly within the pinned or unpinned sections to reorder folders without interfering with chat drag-and-drop or action buttons. Pinned folders maintain an independent `pinnedSortIndex` so unpinning always restores a folder's original position, and cross-device sync merges sort updates independently from edits and deletion tombstones.
- **Firefox MV3 compatibility & latest Gemini web UI support** (#6): Restored Firefox MV3 background/packaging support (`npm run package:firefox`) with safe fallbacks when `storage.session` or the Navigation API is absent, and hardened pinned-title parsing, split Pinned/All chat list handling, composer root detection, and incremental response fold deduplication for Gemini's latest web UI.
- **Runtime & packaging polish**: Reduced unnecessary alert/unread scans and sync serialization overhead, and suppressed Windows PowerShell `Compress-Archive` progress bar errors during packaging.

## v3.2.1

- **3-level unread indicators** (#5): Unread dots now surface across project chats, project rows, and the collapsed **Projects** section header (including background streaming completions and virtualized lists), clearing automatically when you open the chat or switch accounts.
- **Automatic cleanup of deleted chats**: Removed false-positive `MISSING` badges; project chats deleted from Gemini on another device or in the native sidebar now fade out cleanly via sidebar window-transition detection and native missing-chat alert handling across both SPA transitions and page reloads.
- **New chat in project & Prompt Library polish**: Kept the `New chat in <Project>` pill visible and recentered when collapsing or reopening Gemini's sidebar (including automatic assignment with an **Undo** toast if you send while collapsed), prevented the Prompt Library from overlapping the `New chat in <Project>` pill on tall multi-line drafts, updated the Prompt Library composer button to the colored Kubai duotone sticky-notes icon, and improved Prompt Library viewport clamping and hidden-toolbar handling.
- **Response folding & performance**: Aligned response folding keyboard Tab order with the visual layout so forward `Tab` from the top fold control traverses visible links and code controls before reaching the bottom fold control; narrowed streaming observers and bounded sync/composer scans for smoother long-chat performance.
- **Reliability hardening**: Centralized durable storage writes in the background service worker, unified same-origin chat link and localized menu matching, and encapsulated content runtime coordinators with complete teardown lifecycles.

## v3.2.0

- **New chat in project**: Added a quick compose icon button (`New chat in project`) that reveals beside the project row menu (`⋮`) on hover/focus with a viewport-clamped tooltip. Clicking it navigates straight to Gemini's blank `/app` composer (including from `/agent`, `/library`, `/image`, `/notebook`, or existing conversations), shows a dismissible `New chat in <Project>` pill that adapts as multi-line input grows, and automatically files and expands the newly created conversation into that project with an **Undo** toast once the first message creates a `/app/<id>` chat. Automatically disarms on manual cancellation, native New chat clicks, history navigation, browser Back/Forward, route account-index changes, or project deletion.

## v3.1.9

- Fixed drag-and-drop failing after the first chat and foldered chats being falsely marked `MISSING` on non-English / non-Chinese Gemini Base UI sidebars (such as Korean, Japanese, and European locales): updated the conversation-list fallback to resolve the lowest common ancestor of all native `/app/<id>` links (excluding `#gemini-projects-host`), stepped out of single-row `[data-test-id="conversation"]` wrappers on single-chat accounts, and added `new-chat-button` sidebar detection for empty accounts.
- Hardened native chat three-dot menu recognition and delete-item anchoring to prefer language-independent `data-test-id` attributes and exact Material icon names (`share_2`, `push_pin` / `keep`, `edit`, `delete`) across all locales while excluding extension-injected menu items.

## v3.1.8

- Fixed **Share**, **Rename**, and **Delete** inside Project chat menus showing `Action unavailable right now. Please try again.` on Gemini's Base UI sidebar: temporarily restores an out-of-flow invisible layout box (`position: fixed; opacity: 0; pointer-events: none`) for hidden native chat rows during proxy clicks so Base UI menus no longer self-dismiss on `display: none` triggers, and prevents reused open portals from being rejected by stale closing attributes on rapid repeated actions.

## v3.1.7

- Fixed clicking a destination project inside **Move to Project** on uncategorized Gemini chats by guarding Shadow DOM submenu presses against Base UI's `document`-capture outside-press dismissal and suppressing closing-portal flashes after moving a chat.
- Eliminated menu edge-flip jumps and exit flips by injecting **Move to Project** synchronously during Base UI's `data-starting-style` mount, resolving unscaled submenu anchor bounds during scale-in animations, retiring exiting triggers without shrinking closing menus, and preventing default focus rings on mouse open (`tabIndex = -1` with `:focus-visible` outlines).
- Hardened menu, panel, and multi-tab reliability: prevented failed-injection observer retry loops, isolated pre-existing menus during A→B chat switches, preserved open menus across `window.resize`, kept scrollable menu keyboard focus and project chat menus aligned, enforced atomic background Undo checks and serialized cross-tab response fold merges, added `ResizeObserver` sidebar lifecycle tracking, enabled unassign drops on collapsed/empty `All` sections, disabled clipped Tab stops on folded responses, and restored Prompt Library focus when a focused item is deleted in another tab.

## v3.1.6

- Fixed **Move to Project** intermittently missing in uncategorized Gemini chat menus by handling Base UI `click`-phase mounting (including long presses and high-refresh-rate displays), filtering closing/hidden-anchor and other-chat menus, supporting scrollable menus, and recognizing `[data-test-id="conversation"]` rows directly.

## v3.1.5

- Restored Prompt Library injection, button clicks, `/` and `Alt+/` triggers, and multi-line prompt insertion for Gemini’s updated Lexical composer layout, aligning the Prompts button horizontally next to `+` and floating the picker cleanly above the composer pill.
- Updated sidebar integration for Gemini’s new React and Base UI sidebar: anchored the Projects panel outside the native `All` section with even section spacing, restored flash-free native `Share` / `Rename` / `Delete` action proxying for Base UI menus (including repeated clicks), fixed `Move to Project` menu item height, color, and Escape dismissal, and supported single-chat row hiding and `All` drop-to-unassign.
- Fixed response folding keys colliding on Gemini’s `settled` turn state attribute so folding one reply only folds that reply.
- Unified extension UI typography on Google Sans Flex / Google Sans, fixed submenu pin sizing, and preserved Projects section menu focus.

## v3.1.4

- Reduced sidebar indentation so chat titles have more room. Vertical guides line up with project icons, and chat dots line up with project names.
- Aligned the right edges of project and chat hover backgrounds and centered both three-dot menus on the same vertical line.

## v3.1.3

- Create projects from the Projects header. The heading now follows Gemini’s sidebar typography and spacing, and two-tone icons have stronger contrast.
- Both Move to Project menus show pinned projects first with the same pin icons and order as the sidebar.
- Large project lists render chats on demand and reuse existing rows when switching chats.
- Google Drive status updates preserve menu controls. Opening help keeps the menu in place and lets you scroll inside it on smaller screens.

## v3.1.2

- **Instant Project & Prompt Saves**: Decoupled local extension writes from Google Drive HTTP sync so creating or editing projects and prompts finishes immediately while background sync coalesces and reconciles safely across devices.
- **Interaction & UI Polish**: Stabilized Prompt Library height during search filtering, wired Cancel/`×` to the unsaved-draft guard, added `{{variable}}` highlight preview and shortcut hints, improved icon/color contrast in the New Project dialog, completed **Move to Project → New Project** auto-assignment with an **Undo** toast, strengthened project delete confirmation with `Chats stay in Gemini` reassurance, and refined response folding with an unmasked **Expand response** pill, bottom-right collapse control on tall responses, keyboard focus handoff, and a live **Response folding** toggle in the Projects `⋮` menu.
- **Gentle In-App Rating Prompt & Edge Support**: Added a local-only in-app rating prompt card across all 9 locales (routing to Chrome Web Store or Microsoft Edge Add-ons) with refined multi-locale store metadata.

## v3.1.1

- **Kubai Hover Icon Motion & Global `Icon motion` Toggle**: Added authentic Kubai Icons hover animations across all 30 project icons in all 3 styles (`Outline`, `Solid`, `Duotone` — 90 animated icons) on both sidebar project rows and the modal icon picker, paired with a local-only **Icon motion** toggle switch at the bottom of the Projects `⋮` menu (`default: on`) that syncs live across tabs and respects `prefers-reduced-motion`.
- **Reliability & Edge-Case Hardening**: Fixed deterministic end-of-cycle stopping for looping line animations (such as `Globe`), pruned detached SVG motion controllers on re-render, added RTL support for the menu toggle switch, added short-viewport vertical scrolling to the `⋮` menu, and documented MIT attribution for the Kubai motion runtime in `THIRD_PARTY_NOTICES.md`.

## v3.1.0

- **Redesigned Extension Icon (Prism Index · Cotton Candy Sky V3)**: Replaced the toolbar and store icon set (`16 / 32 / 48 / 128px`) with a crisp multi-layer Liquid Glass design rendered via Apple Icon Composer, fully stripped of PNG metadata.
- **Native Chat Actions Inside Projects (`Share`, `Rename`, `Delete`)**: Added seamless native action proxying directly inside project chat menus with zero menu flash, strict per-chat menu ownership isolation, and confirmed-delete cleanup.
- **Optimistic UI & Forgiving `Undo` Toast**: Instant visual updates for moving chats and pinning projects with layered state replay (preventing stale storage snapshots from snapping back) and a hover-pausable `Undo` toast guarded against cross-tab overwrites.
- **Submenu Precision & Menu Polish**: Added safe-triangle Steering Law + hover intent to **Move to Project** submenus (both native and project chat menus), drag-hover auto-expand on collapsed projects, session-level expanded-project persistence, and clean mouse-vs-keyboard menu focus behavior.
- **Frame Pacing, SPA Sync & Reliability**: Synced active chat highlights instantly on Gemini SPA navigation via the Navigation API, replaced Prompt Library idle `rAF` polling with event/ResizeObserver positioning, added keyboard-vs-pointer selection disambiguation, unsaved-draft discard guard, and form locking while saving; improved response-folding scroll anchoring, invisible hit targets, and multi-tab fold delta merging.

## v3.0.1

- Added Chrome Web Store multi-language extension metadata (`_locales/`) across 9 locales (`en`, `zh_CN`, `zh_TW`, `pt_BR`, `de`, `ko`, `ja`, `vi`, `it`) with updated **Projects & Folders for Gemini™** naming and summary.
- Hardened store and GitHub release packaging with `_locales/` validation, clean staging resets, exact ZIP entry verification, and automated leak sanitization checks across scripts, JSON, and PNG metadata.
- Clarified privacy documentation for Google Drive Sync `login_hint` silent token renewal and manual source-build instructions.

## v3.0.0

- Added optional **Google Drive Sync** (`appDataFolder`) for cross-device and cross-browser syncing of Projects, project chat assignments, and the Prompt Library across Chrome, Edge, Brave, Aside, Arc, and other Chromium browsers (pure local-only by default).
- Unified Google Drive controls (Connect, Sync now, Reconnect, Disconnect), inline `?` help guide, and local Backup / Restore into the Projects header `⋮` menu.
- Hardened multi-device sync reliability: per-entity conflict merging with 30-day tombstones, deterministic default prompt IDs with automatic duplicate cleanup, multi-account silent token renewal with account verification, non-blocking local cold start, request timeouts, transient retry, and offline backoff recovery.
- Upgraded local Backup Restore to write atomically and propagate cleanly to connected Google Drive devices.
- Fixed Gemini's native chat menu remaining open after clicking a destination inside **Move to Project**.

## v2.0.11

- Replaced the Outline and Solid project icon sets with Kubai Icons (`icons-line/` at stroke width `1.75`) so Outline, Solid, and Duotone icons share one consistent visual language.
- Unified extension UI control icons (Prompt Library entry and editor actions, sidebar and chat menus, backup/restore controls, and response folding toggle) with Kubai Icons.
- Added per-instance SVG mask and clip-path IDs across all Kubai icons to prevent cross-icon rendering conflicts, and updated third-party notices and credits.

## v2.0.10

- Unified pill curvature and concentric outer corner radii across project dialogs, the Prompt Library, prompt editors, and context menus.
- Replaced harsh focus and selection outlines with subtle luminance and tonal surface states across inputs, color swatches, icon tiles, and the icon style switcher.
- Polished micro-interactions: smoother cross-fade when returning from the prompt editor to the Prompt Library, `Enter` and `Cmd/Ctrl+Enter` keyboard flow in the prompt editor, subtle list scroll fade, project chat counts on sidebar rows, and an animated chevron toggle for response folding.

## v2.0.9

- Added Duotone icons and let each project save its own icon style.
- Made the multicolor palette the default for new projects. Preset colors are still available.

## v2.0.8

- Added Outline and Solid icons. The selection ring now matches the chosen color swatch.
- Added drag-and-drop for chats and improved keyboard navigation in project menus.
- Updated Prompt Library shortcuts and preserved drafts and active selections when inserting a prompt.
- Improved syncing across tabs and added full validation before restoring a backup.

## v2.0.6

- Fixed the Prompt Library button appearing in Gemini's Chat / Task switch on initial load. The extension now looks for **Upload & tools** and skips the mode switch.
- Updated the Prompt Library and its editor with neutral light and dark surfaces, consistent serif headings, larger concentric corner radii, and even spacing around controls. Added full two-line previews, a dedicated **New Prompt** button, clearer keyboard focus, and save feedback. Project and prompt dialogs now share the same heading style.
- Gave the Prompt Library button a circular hover state that follows Gemini's theme, and added a subtle background and border to the edit button.
- Kept the picker within the viewport when search results or window dimensions change.

## v2.0.4

- Saved pinned projects across sessions and added icons to the compact project menu.
- Sized chat menus and project destination lists to fit their labels. Long lists scroll within the viewport.
- Fixed a loop where folding responses repeatedly updated the page while idle.

## v2.0.3

- Renamed the extension to `Gemini Folders — Projects & Prompt Library`.
- Used the same Conversation Index icon in the Chrome toolbar, on the extensions page, and in the store listing.

## v2.0.2

- Fixed sidebar jitter when the Projects panel was inserted outside Gemini's main navigation.
- Updated chat history detection for Gemini's Chat and Spark sidebars.
- Kept Projects visible when Recents is collapsed or the account has no chat history.
- Fixed Projects disappearing when switching from Spark back to Chat.
- Fixed duplicate response-fold buttons and project and chat menus that closed as soon as they opened.

## v2.0.1

- Limited website access to Gemini to meet Chrome Web Store requirements.
- Removed permissions for ChatGPT and its legacy domain from the extension manifest.

## v2.0.0

- Restored Projects after the Gemini sidebar update.
- Made it easier to choose icons and colors in the **New Project** dialog.
- Improved how projects handle chats deleted from Gemini history on another device.
- Marked missing chats so the rest of the project list stays intact.
- Improved menus for moving, removing, editing, and deleting projects or chats.
- Added controls for backing up and restoring local data.
- Refined the Prompt Library layout and controls.
