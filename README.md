<img src="desktop/icon.svg" alt="" width="80" />

# Papiro LaTeX

A LaTeX editor for Windows that works offline and has no compile time limit.

![The editor with the file list and outline on the left, the source in the middle and the compiled PDF on the right](docs/images/editor.png)

## Features

- Editor and PDF side by side, with a collapsible file list
- Compiles with the same `latexmk` command Overleaf uses (pdfLaTeX, LaTeX, XeLaTeX, LuaLaTeX)
- Autosave, auto-compile, and errors that jump to their line
- Click the PDF to jump to the source line, and show the cursor's line in the PDF (SyncTeX)
- Autocomplete for commands, environments, `\ref` labels and `\cite` keys from your `.bib` files
- A toolbar for formatting, tables, figures and a searchable symbol palette
- Project templates: article, thesis, Beamer, IEEE conference paper and CV
- A log panel for errors, warnings and bad boxes, with markers in the editor margin
- Warnings for things that work on Windows but fail on Overleaf
- File history with labels, diffs and undoable restores, kept in a git repository inside each project
- A file outline of the whole project, search and replace across all files, and a word count (`texcount`)
- Rename and copy projects; the project list shows the last change
- Editor themes, font size and line height
- Dark mode

| Dark mode with the One Dark editor theme | File history with labels and a diff |
|---|---|
| ![Dark mode](docs/images/dark.png) | ![The History panel comparing two labelled versions](docs/images/history.png) |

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
| Ctrl+Shift+F | Search in all files |
| Alt+Enter | Show the cursor's line in the PDF |
| Click in the PDF | Jump to that line in the editor |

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

To retake the screenshots in `docs/images`, start `npm run dev`, create a project named
**Demo paper** with at least one labelled version, and run:

```powershell
npx electron scripts/screenshots.cjs
```

## License

[MIT](LICENSE)
