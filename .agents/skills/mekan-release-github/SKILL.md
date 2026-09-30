---
name: mekan-release-github
description: 'Use when publishing a Mekan Terminal build to GitHub Releases for distribution and auto-update — builds and uploads the NSIS installer with electron-builder --publish always. Triggers: "publish release", "enviar para o github", "release to github", "ship a new version to users".'
---

# Mekan Release GitHub

## Overview

Build Mekan Terminal and upload it as a **GitHub Release** on `MekanYsmos-Software/mekan-terminal`.
Existing users get auto-update notifications via `electron-updater` (`latest.yml` metadata).

This publishes to an external service — **confirm the version with the user before uploading.**
For a local-only build, use the `mekan-build-local` skill instead.

## Prerequisites

- `GH_TOKEN` in `.env.local` (gitignored) — a fine-grained PAT with `contents:write` on the repo.
- `electron-builder.yml` already targets `provider: github`, `owner: MekanYsmos-Software`,
  `repo: mekan-terminal`.

## Steps

1. **Confirm the release version.** Read `version` from `package.json`. If the user wants a new
   version, bump first: `npm version patch --no-git-tag-version` (or minor/major). The release
   tag/name comes from this value — do not upload a version that already exists on GitHub.

2. **Load `GH_TOKEN` into the environment and publish.**

   PowerShell (Windows — the canonical path from AGENTS.md):
   ```powershell
   Get-Content .env.local | ForEach-Object { $k,$v = $_ -split '=',2; [Environment]::SetEnvironmentVariable($k,$v,'Process') }
   npx electron-builder --win --publish always
   ```

   Bash (WSL/Linux):
   ```bash
   set -a; . ./.env.local; set +a
   npx electron-builder --win --publish always
   ```

3. **Verify the release.** Confirm the installer + `latest.yml` uploaded to the GitHub Release
   (check the release page or `gh release view v<version>`). Report the release URL to the user.

## Notes

- `--publish always` uploads even on a non-tagged build; that is intended here.
- Keep `version` in `package.json` in sync — electron-builder uses it as the release version and
  `electron-updater` compares against it for update prompts.
- Never print or commit `GH_TOKEN`; `.env*` is gitignored.

## Common Mistakes

- Publishing a version that already exists as a GitHub Release (electron-builder errors or draft
  conflicts). Always bump/confirm the version first.
- Running publish without loading `GH_TOKEN` — electron-builder fails auth or silently skips the
  GitHub upload.
