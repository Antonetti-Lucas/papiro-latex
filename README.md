<img src="desktop/icon.svg" alt="" width="80" />

# Papiro LaTeX

A LaTeX editor for Windows that works offline and has no compile time limit.

- Editor and PDF side by side, with a collapsible file list
- Compiles with the same `latexmk` command Overleaf uses (pdfLaTeX, LaTeX, XeLaTeX, LuaLaTeX)
- Autosave, auto-compile, and errors that jump to their line
- Warnings for things that work on Windows but fail on Overleaf
- File history with labels, diffs and undoable restores, kept in a git repository inside each project
- Dark mode

## Requirements

- [Node.js](https://nodejs.org) 22 or newer
- [Git](https://git-scm.com), for the file history
- [TeX Live](https://tug.org/texlive/windows.html), full scheme

## Install

```powershell
npm install
```

```powershell
npm run shortcut
```

This adds a **Papiro LaTeX** icon to the desktop and the Start menu. Opening it starts the
app in its own window; closing the window stops it. After updating the code, run
`npm run build`.

## Projects

Each project is a folder in `projects/`. Opening a folder you copied there asks whether you
trust it, because a trusted project can run programs while compiling. The answer is saved
inside the folder, so only copy in projects from sources you trust.

## Shortcuts

| Keys | Action |
|---|---|
| Ctrl+S | Save and compile |
| Ctrl+Enter | Compile |
| Ctrl+B | Show or hide the file list |

## Development

```powershell
npm run dev
```

Then open <http://localhost:5173>.

```powershell
npm test
```

```powershell
npm run typecheck
```

## License

[MIT](LICENSE)
