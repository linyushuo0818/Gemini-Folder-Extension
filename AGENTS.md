# AGENTS.md

Engineering invariants and contributor guidelines for **Projects & Folders for Gemini™** (`gemini-project-extension`).

## Repository Map

- `src/background.ts` — MV3 service worker entry point (top-level listener registration).
- `src/background/service.ts` — Background message router, serialized local persistence, optimistic undo checks, review prompt state, and response fold merging.
- `src/background/cloudSync.ts` — `CloudSyncManager` (reconcile, debounced/immediate push, backup restore preparation, tombstones).
- `src/background/googleDriveSync.ts` — OAuth (`chrome.identity.launchWebAuthFlow`) and Google Drive `appDataFolder` REST client.
- `src/shared/` — Pure domain schemas, storage normalization, sync merge logic (`sync.ts`), backup validation (`backup.ts`), prompts (`prompts.ts`), response folding (`responseFolding.ts`), review prompt eligibility (`reviewPrompt.ts`), and WebExtension wrappers (`webext.ts`).
- `src/content/index.ts` — Content script orchestration (sidebar mount, SPA navigation tracking, multi-tab storage sync, native chat hiding, optimistic UI, undo toast).
- `src/content/dom/` — Gemini DOM anchors (`anchors.ts`), Base UI menu injection (`menus.ts`), native action proxying (`nativeChatActions.ts`), drag state (`dragState.ts`).
- `src/content/ui/` — Shadow DOM Projects panel, modals, menus, Kubai icons, hover icon motion, warm neutral theming (`surfaceTheme.ts`, `theme.ts`, `radii.ts`, `typography.ts`).
- `src/content/prompts/` — Prompt Library store, composer integration, picker, and editor.
- `src/content/gemini/responseFolding.ts` — Response folding observer, circuit breaker, and fold state persistence.
- `public/` — `manifest.json`, `_locales/` (9 locales), and extension icons.
- `scripts/` — `build.mjs`, `test.mjs`, `package-store.mjs`, `package-lib.mjs`.
- `tests/` — Automated Node (`node:test`) suites bundled via Vite.

## Architecture & State Invariants

1. **Single background writer per durable scope**: All mutations and migrations touching `STORAGE_KEY`, `PROMPTS_KEY`, `SYNC_LOCAL_META_KEY`, `DRIVE_AUTH_STORAGE_KEY`, or `RESPONSE_FOLDS_KEY` must execute through `src/background/service.ts` so in-memory caches (`cachedState`, `cachedPrompts`, `CloudSyncManager.localMeta`), serialization queues, and `restoreBarrier` stay consistent. Never mutate these keys directly from content scripts.
2. **No nested cross-queue locks**: Never await one serialized queue from inside another (e.g., `runReviewSerialized` vs `runSerialized`) in opposite orders; read snapshots or release one queue before acquiring another to prevent AB-BA deadlocks.
3. **Explicit protocol identity vs storage scope**: Keep page/user identity distinct from resolved storage scopes in background messages; resolve target storage scopes in one place (the background service) and bind async writes, modals, and Drive responses to the originating scope/generation so stale responses are discarded on navigation or account switches.
4. **Local-first, opt-in cloud sync**: Default mode makes zero network or OAuth calls. Local mutations must succeed and persist before background Drive sync runs. Never overwrite local or remote data with unverified or mismatched Drive accounts; fail closed when identity verification fails.
5. **MV3 isolated world**: Content scripts run in Chrome's isolated world (`public/manifest.json`) and cannot read page JS globals (such as `window.WIZ_global_data`). Do not rely on page globals from content scripts.
6. **Gemini DOM & Base UI resilience**: Keep DOM selectors narrow and scoped (never match arbitrary chat content or user-generated text). Preserve existing Base UI menu injection timing, out-of-flow proxy click handling, and Shadow DOM focus guards.

## UI, Icons & Documentation Rules

- **Shadow DOM UI only**: All extension panels, menus, and confirmation flows live inside the Shadow DOM using the pure neutral surface system (`surfaceTheme.ts`, `theme.ts`, `radii.ts`, `typography.ts`). Do not use native browser `window.alert()`, `window.confirm()`, or `window.prompt()`.
- **Continuous-curvature concentric geometry (`radii.ts`)**: Floating dialogs and overlays follow Apple HIG concentric corner math (`R_outer = R_inner + inset`) with continuous squircle curvature (`corner-shape: var(--gp-corner-shape)` -> `superellipse(1.4)` where supported):
  - **Modals (Create/Edit Project, New/Edit Prompt)**: `36px` inputs and pill/circle footer buttons (`18px` radius), `18px` multiline textarea shell radius, and `14px` control inset yielding a `32px` outer modal radius; modal titles stay inset `20px` from top/left so large outer corners never crowd headings. Inline metadata (token estimate, detected variable chips) lives inside the textarea container rather than adding a blank row above footer actions.
  - **Prompt Library**: `34px` floating liquid-glass header controls (`17px` radius) + `10px` inset yielding a `27px` outer radius with `17px` list items.
  - **Menus with fixed submenus**: Never apply `backdrop-filter` or `transform` directly to `.gp-chat-menu` (which contains a `position: fixed` `.gp-submenu`); render frosted glass on `.gp-chat-menu::before` so the submenu stays viewport-positioned.
- **Kubai Icons & attribution**: Keep project icons (`outline`, `solid`, `duotone`) and UI control icons (`uiIcons.ts`) aligned with **Kubai Icons** (`stroke-width="1.75"` for line/solid/UI) with `__K__` per-instance SVG mask/clipPath ID replacement. Update `THIRD_PARTY_NOTICES.md` whenever icon sources or commits change; `scripts/build.mjs` prepends `THIRD_PARTY_NOTICES.md` to `dist/content.js`.
- **Public repository hygiene**: Keep `README.md` English-only and user-facing. Put release notes in `CHANGELOG.md`. Do not commit local developer paths, store listing drafts, or private operational notes.

## Privacy & Packaging Rules

- **Manifest permissions**: Keep host matching restricted to `https://gemini.google.com/*` and permissions restricted to `storage` and `identity` (no `identity.email`, no `host_permissions` for `googleapis.com`).
- **Email & credential handling**: Match `README.md` privacy commitments strictly. OAuth tokens and `loginHint` stay local-only in `chrome.storage.local` and must never enter Drive sync payloads, exported JSON backups, or page-accessible `window.sessionStorage` / `window.localStorage` keys.
- **Store vs GitHub packages**: `npm run package:store` strips the pinned `"key"` from `manifest.json` for Chrome Web Store / Edge Add-ons; `npm run package:github` keeps `"key"` for unpacked manual installs (OAuth redirect URI stability). Do not bump versions in `package.json`, `package-lock.json`, or `public/manifest.json` outside release commits.

## Verification Commands

Run from the repository root:

```bash
npm run lint
npm test
npm run build
```

For release or packaging changes, also verify:

```bash
npm run package:store
npm run package:github
```

Tests that cover content-to-background flows (storage routing, account/mode switches, backup/restore, sync triggers) should exercise the real message payloads emitted by content scripts and stores, not only direct `service.handleMessage()` calls with synthetic arguments.

## Parallel Worktree & Review Checklist

- **Isolated worktrees**: Keep parallel feature work and read-only audits in separate Git worktrees (running `npm ci` inside each fresh worktree) so concurrent edits, tests, and `dist/` builds do not collide.
- **Defensive audit checklist**: Before merging non-trivial changes to `main`, verify:
  1. All durable storage writes route through `src/background/service.ts` with no cross-queue AB-BA lock nesting.
  2. Scope/account checks fail closed and discard stale async responses across navigation or identity switches.
  3. All UI stays inside the Shadow DOM with zero native browser dialogs and narrow Gemini DOM selectors.
  4. Manifest permissions remain minimal and no OAuth tokens or plaintext email identifiers leak to Drive sync payloads, exported JSON backups, or page-accessible storage.
  5. `npm run lint`, `npm test`, and `npm run build` pass cleanly on the exact commit under review.
