---
name: mekan-build-local
description: 'Use when building a new local version or installer of Mekan Terminal WITHOUT publishing — bumps the version in package.json and produces the NSIS .exe in release/. Triggers: "build local", "próxima versão local", "generate a local build/installer", "package locally".'
---

# Mekan Build Local

## Overview

Produce the next local version of Mekan Terminal — bump the version, compile main + renderer,
and package the Windows NSIS installer into `release/`. **Does not publish anything** to GitHub.

To publish an existing build as a GitHub Release, use the `mekan-release-github` skill instead.

## Steps

1. **Confirm the version bump.** Read current `version` from `package.json`. Default to a patch
   bump unless the user asked for minor/major. Bump without creating a git tag:

   ```bash
   npm version patch --no-git-tag-version   # or: minor | major
   ```

2. **Build main + renderer:**

   ```bash
   npm run build
   ```

3. **Package without publishing** (guarantees no accidental upload):

   ```bash
   npx electron-builder --publish never
   ```

4. **Report the artifact.** The installer lands at `release/Mekan Terminal Setup <version>.exe`
   (config: `electron-builder.yml` → `directories.output: release`). Confirm it exists and
   report the path + version to the user.

## Notes

- `release/` and `.env*` are gitignored — build artifacts are never committed.
- Steps 2–3 are equivalent to the `npm run package` script, but with `--publish never` added
  as an explicit safety net so a local build can never push to GitHub Releases.
- Do NOT bump the version or commit unless the user asked — a local build is throwaway.
  Ask before committing the `package.json` version change.

## Common Mistakes

- Running `npm run package` (which may honor electron-builder's default publish behavior) when
  the intent is local-only. Always pass `--publish never` for a local build.
- Forgetting the version bump, producing a `.exe` with the same name as the previous build and
  silently overwriting it in `release/`.
