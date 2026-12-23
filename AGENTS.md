# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

Personal dotfiles deployed with GNU Stow. The repo root mirrors `$HOME` - a file at `./.zshrc` becomes `~/.zshrc`, `./.config/hypr/hyprland.conf` becomes `~/.config/hypr/hyprland.conf`. `bin/` is stowed separately into `~/.local/bin`.

## Common commands

The `Makefile` is the canonical entry point — prefer `make <target>` over invoking the underlying tools directly.

- `make link` - `stow --restow` everything into `$HOME`, including a separate `bin/` package into `~/.local/bin`. Run this after adding/renaming files at the repo root.
- `make link-delete` - remove all current stow symlinks.
- `make link-delete-legacy-bin` - remove the old `bin/` links from `/usr/local/bin`. Run this once on systems that used the previous system-wide target.
- `make self-installers` - install rustup and the stable Rust toolchain, including `rustc` and `cargo`.
- `make arch-init` - full bootstrap on Arch (`self-installers` + `pacman` + `aur` + `tpm` + `go-install` + `zsh` + `link` + `agents` + `gsettings`).
- `make agents` - install herdr, Pi, OMP and billion-context; install Pi's pi-lens/billion-context packages and native billion-context integrations for OMP/OpenCode. Wire herdr for Claude, Pi and OpenCode, set Pi/OMP main-model defaults, and install Playwright Firefox. Ordered after `link` in `arch-init`; OpenCode itself comes from `pkgs/common`.
- `make arkenfox` — fetch/refresh the arkenfox `user.js` toolchain into `~/.mozilla/firefox/user.arkenfox/` and apply it. Note the comment in the target: the Firefox profile must already exist at that path (create via `firefox -p`) before running.
- `make arkenfox-apply` — re-apply the existing arkenfox `user-overrides.js` without re-fetching the upstream toolchain.
- `make osx-packages` / `make osx-shims` — macOS equivalents of the Arch package targets.

There is no test/lint/build pipeline — this is config, not code.

## Things to know before editing

### Stow ignore list
`.stow-local-ignore` controls what stow will *not* link. If you add a top-level file that shouldn't end up in `$HOME` (docs, repo metadata, build outputs), add it there or stow will create a symlink to it.

### `bin/` is stowed separately
Files under `bin/` are linked into `~/.local/bin` via the second `stow` invocation in the `link` target. They need to be executable and self-contained shell scripts. `bin/op-ssh-sign` is referenced from `.gitconfig` (`gpg.ssh.program`) - renaming it will break commit signing.

### Git identity is per-remote, not global
`.gitconfig` sets `user.useConfigOnly = true` and has no default `user.email`. Identity is selected via `includeIf "hasconfig:remote.*.url:..."` rules pointing at `.gitconfig.github`, `.gitconfig.codeberg`, and (untracked) `.gitconfig.work`. Consequence: in a fresh clone with no matching remote, `git commit` will refuse to run until an include matches. When adding support for a new forge, add both the `https://` and `git@` URL forms — both must be covered or one clone style will silently fall through.

### `.zshrc` sources from `scripts/`
`.zshrc` sources `scripts/funcs.sh` (shell helpers like `command_exists`, `git_main_branch`) and `scripts/aliases.sh` (the large `g*` git alias set, `k`/`d`/`dc`/`t` shortcuts). Both files run in every interactive shell — keep them fast and side-effect-free at source time. `~/work.sh` is sourced if present but is gitignored.

### Firefox config is selectively tracked
`.gitignore` excludes nearly everything under `.mozilla/firefox/` except the arkenfox toolchain inputs: `user.arkenfox/user-overrides.js` and `user.arkenfox/chrome/userChrome.css`. Don't add other files under that path expecting them to be tracked — check `.gitignore` first.

### Global agent instructions
`.config/agents/AGENTS.md` is the canonical user-global instruction file. Agent harnesses do not yet share one global lookup path, so tracked relative symlinks expose it at each supported location:

- `.claude/CLAUDE.md` for Claude Code
- `.config/opencode/AGENTS.md` for opencode
- `.pi/agent/AGENTS.md` for Pi
- `.omp/agent/RULES.md` for OMP (native task children retain RULES, not AGENTS)
- `.codex/AGENTS.md` for Codex

Edit only the canonical file. Keep the symlinks relative so they remain portable when stowed.

Portable skill trees, specialist role bodies and Factory policy live under `.config/agents/{skills,roles,prompts}`. Pi and OMP keep native role frontmatter in their own `agent/agents/` directories and explicitly read the shared bodies. OpenCode binds the bodies with `{file:../agents/roles/<name>.md}` in `.config/opencode/opencode.jsonc`. Edit policy in the canonical files and models/tools/permissions in native metadata. `/factory` must stop affected work when a native mechanism cannot meet its exact-base, fresh-context, checkout-placement or review guarantees.

OMP registers `/factory` from `.omp/agent/extensions/factory/`; Pi and OpenCode keep their existing prompt bindings. In OMP, `/factory --coordinator-worktree <goal>` prepares a clean coordinator and prints a command to open it. `/factory resume <id>` reads the durable records from the repository's Git common directory. Factory uses committed inputs only and publishes local `factory/<run>/<deliverable>` branches without moving the invoking checkout.

### `.claude/` in this repo == `~/.claude/`
Because of the stow layout, `.claude/CLAUDE.md` here becomes Claude Code's user-global instructions file. Only `CLAUDE.md`, `settings.json`, `statusline.sh`, `commands/`, and selected `skills/` content under `.claude/` are tracked (see `.gitignore`); everything else is local state.

`~/.claude` is the stow symlink itself, so anything that writes into it lands in this working tree. `herdr integration install claude` writes `hooks/herdr-agent-state.sh` (gitignored) plus a `SessionStart` hook block into the *tracked* `settings.json`. That block holds an absolute `$HOME` path, so a first bootstrap on a new machine rewrites it; commit or discard the diff deliberately.

### Native plugin state
Pi records packages and mutable settings in ignored `~/.pi/agent/settings.json`. OMP records its model roles and native billion-context extension path in ignored `~/.omp/agent/config.yml`. `make agents` configures both imperatively.

For OpenCode V2, tracked `opencode.jsonc` owns portable model/role bindings. The official billion-context installer writes generated absolute plugin paths into ignored `~/.config/opencode/opencode.json`; OpenCode loads both files. Use `OPENCODE_CONFIG="$HOME/.config/opencode/opencode.json" bili plugin ...` (or `bili doctor`) to inspect or maintain that runtime layer. Do not track generated shims or backup files. `make link` precreates OMP/OpenCode directories to keep mutable state outside the repository. Credentials remain owned by each harness; bootstrap does not copy them.
