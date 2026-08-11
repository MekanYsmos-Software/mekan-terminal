# Mekan Terminal

Electron desktop app — a terminal manager with project sidebar, split panes, and git worktree management.

## Tech Stack

- **Main process:** Electron 33, TypeScript, node-pty, simple-git
- **Renderer:** React 19, Zustand, xterm.js, Tailwind CSS, Allotment (split panes)
- **Build:** Vite (separate configs for main + renderer), electron-builder (NSIS installer)
- **Target:** Windows x64

## Project Structure

```
src/
  main/           # Electron main process
    ipc/          # IPC handlers (projects, git, terminals)
    config-store.ts  # Persists data to ~/.mekan/
    pty-manager.ts   # Terminal process management
    preload.ts       # Context bridge for renderer
  renderer/       # React frontend
    components/   # UI components (Sidebar, TerminalGrid, GitPanel, etc.)
    stores/       # Zustand stores (projects, terminals)
    assets/       # Static assets
  shared/
    types.ts      # Shared TypeScript interfaces
```

## Commands

```bash
npm run dev        # Start dev mode (main + renderer with HMR)
npm run build      # Build main + renderer
npm run package    # Build + create installer (.exe)
npm start          # Run built app directly
```

## Deploying a Release

The app uses electron-builder with GitHub Releases for distribution and auto-update.

### Setup

The `GH_TOKEN` is stored in `.env.local` (gitignored). It's a GitHub Fine-grained PAT with `contents:write` on `MekanYsmos-Software/mekan-terminal`.

### Build + Publish

```powershell
# Load token into session
Get-Content .env.local | ForEach-Object { $k,$v = $_ -split '=',2; [Environment]::SetEnvironmentVariable($k,$v,'Process') }

# Build and upload to GitHub Releases
npx electron-builder --win --publish always
```

This creates the NSIS installer in `release/` and uploads it as a GitHub Release. The app has `electron-updater` built-in, so existing users get auto-update notifications.

### Version Bump

Update `version` in `package.json` before publishing a new release. electron-builder uses this as the release version.

## Data Storage

User data is stored in `~/.mekan/` (per-user, not bundled with the app):
- `projects.json` — project list
- `layouts/<projectId>.json` — terminal layout per project
- `tasks/<projectId>.json` — tasks per project

## Key Conventions

- IPC channels follow `domain:action` pattern (e.g. `project:add`, `git:branches`, `terminal:spawn`)
- Shell types: `pwsh`, `cmd`, `wsl`
- Frameless window with custom title bar
- **Language: English only.** All UI text, user-facing strings, code comments, commit messages, and identifiers must be in English. No Portuguese in the codebase.
