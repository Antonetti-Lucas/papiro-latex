# latexApp

A single-user LaTeX editor that runs offline on Windows, with no compile time limit.
Editor on the left, PDF on the right, and the same `latexmk` command Overleaf uses.

## Requirements

- Node.js 22 or newer
- TeX Live (full scheme), installed with the
  [official installer](https://tug.org/texlive/windows.html)

## Run

```powershell
npm install
npm run dev
```

Then open <http://localhost:5173>. Projects are stored in `projects/`, which git ignores.

## Check

```powershell
npm test
npm run typecheck
```

## Shortcuts

| Keys | Action |
|---|---|
| Ctrl+S | Save and compile |
| Ctrl+Enter | Compile |
| Ctrl+B | Show or hide the file list |

## Status

Phases 0 and 1 of [PLAN.md](PLAN.md) are done. File history, Overleaf ZIP export and
import, and editing helpers are still to come.

Only copy folders you trust into `projects/`: the trust setting is stored inside the
project folder, so a downloaded project could mark itself as trusted.
