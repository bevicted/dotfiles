# Compact activity

Pi discovers this extension from `~/.pi/agent/extensions/compact-activity/` after the dotfiles are linked. Restart Pi or use `/reload`. To try it without installing, run `pi -e /path/to/compact-activity/index.ts`.

Collapsed bash, codemode, and subagent rows show activity and status; completed rows include Pi's duration when available. Press Ctrl+O (the default `app.tools.expand` binding) to expand or collapse tool output. Pi can display tool images separately from these text renderers.

Run the focused checks with Bun and the installed Pi dependencies (adjust the package path if Pi is installed elsewhere):

```sh
d=$(mktemp -d)
cp .pi/agent/extensions/compact-activity/{index.ts,compact-activity.test.ts} "$d"
ln -s /opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/node_modules "$d/node_modules"
bun test "$d/compact-activity.test.ts"
rm -rf "$d"
```
