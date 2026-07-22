# Local LaTeX Editor

A local browser-based LaTeX editor with source editing, PDF preview, project file management, search, and configurable compilation.

The repository contains only a small example document under `example-project/`. Point the editor at another local LaTeX directory with the `LATEX_PROJECT_ROOT` environment variable.

## Requirements

- Node.js 20 or newer
- A LaTeX distribution with `xelatex`, `pdflatex`, or `lualatex` on `PATH`

## Run on Windows

Double-click `start-latex-editor.cmd`, or run:

```powershell
npm install
npm run build
npm start
```

Then open <http://127.0.0.1:3002>.

To edit a different local project:

```powershell
$env:LATEX_PROJECT_ROOT = 'C:\path\to\your\latex-project'
npm start
```

The project directory must contain a `main.tex` entry point. Files remain on the local machine; the server binds to `127.0.0.1` by default.

## Test

```powershell
npm run build
npm run test:e2e
```

## License

MIT
