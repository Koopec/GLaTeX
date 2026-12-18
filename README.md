# GLaTeX 2

Write LaTeX in Google Docs and compile it to PDF in your browser. There is no server and nothing to install.

GLaTeX 2 is a Google Docs add-on written in Google Apps Script. The Doc holds the LaTeX source, so you keep everything Google Docs offers: sharing, comments, suggestions and version history. Compiling runs on your own computer, inside the browser tab. [Siglum](https://github.com/SiglumProject/siglum) provides pdfTeX from TeX Live 2026 compiled to WebAssembly.

Based on the original GLaTeX by Beyazit Yalcinkaya, Sina Sehlaver and Sena Terzi, which used a Chrome extension, a compile server and a local compiler.

## Features

- **Preview tab.** The PDF opens in its own browser tab next to the Doc. You can compile, zoom and download.
- **Errors by location.** Errors are listed with the tab and line they come from, e.g. `Tab "intro", line 12`.
- **Projects with several files:**
  - Each tab of the Doc is a file: a tab named `intro` is `intro.tex`, and `refs.bib` is `refs.bib`. The main file is the first tab that contains `\documentclass`.
  - `\input`, `\include`, `\subfile`, `\bibliography`, `\usepackage` and `\documentclass` also find files in the Doc's Google Drive folder and its subfolders. These can be Google Docs, `.tex`, `.bib`, `.sty` and `.cls` files, e.g. `\input{chapters/two}` or `\usepackage{styles/mine}`.
- **Images:**
  - `\includegraphics` takes PDF, PNG and JPG files from Drive, including subfolders and `\graphicspath`. It also takes Google Drawings, and images inserted into the Doc whose alt text is the file name.
  - SVG files are converted to PDF in the browser, including draw.io exports. Both `\includegraphics{x.svg}` and the `svg` package's `\includesvg` work.
- **Bibliographies.** BibTeX runs automatically. Biber is not available, so use `biblatex` with `backend=bibtex`.
- **Code-editor look** with light and dark themes:
  - Every line is set in a monospaced font, and the page is pageless with a light or dark background.
  - LaTeX tabs get syntax highlighting for commands, braces, environments, maths, comments and verbatim/listings.
  - `.bib` tabs get BibTeX highlighting.
  - The preview tab colours all tabs when it opens. After that it recolours only the lines that changed.
- **Menus** for Greek letters, arrows, relations and other symbols, and for standard environments.

## Setup

GLaTeX 2 is a container-bound Apps Script project. The files are in [`add-on/`](add-on/).

1. Open the Google Doc and go to **Extensions > Apps Script**.
2. Create the project files and paste in the contents from `add-on/`:
   - `Code.gs`
   - `Highlight.gs` (add it with **+ > Script**)
   - `preview.html` (add it with **+ > HTML**)
   - `appsscript.json` (to see this file, enable **Project Settings > Show "appsscript.json" manifest file**)

   The manifest turns on the Google Docs API (the "Docs" advanced service), which sets the page colour.
3. Deploy the preview as a web app: **Deploy > New deployment > Web app**.
   - Set "Execute as" to **User accessing the web app**.
   - Set "Who has access" to **Anyone with a Google account**.
4. Copy the web app URL (ending in `/exec`) into `WEB_APP_URL` near the top of the preview section in `Code.gs`, then save.
   - A `/dev` URL from **Deploy > Test deployments** also works, but only for people who can edit the script. It always runs the latest saved code.
5. Reload the Doc and choose **Extensions > GLaTeX 2 > Start GLaTeX 2**. Accept the permissions prompt.

## Usage

- **Start GLaTeX 2** applies the editor look and opens the preview tab.
- **Open preview** opens the preview tab again.
- **Recommended: use the preview in split view, side by side with the Doc.** Use your browser's split view (in Chrome, right-click the preview tab and choose *Add tab to split view*), or drag the preview tab out into its own window and snap the two windows to the left and right halves of the screen.
  - You see the PDF while you write.
  - The preview tab compiles and keeps the syntax colours in the Doc up to date. Browsers slow down tabs that are hidden behind others, so colours update much faster when the preview is visible.
- The first compile downloads the TeX engine and fonts, which takes a little longer. They are cached in the browser afterwards.
- Keyboard shortcuts in the preview tab:

  | Action | Shortcut |
  | --- | --- |
  | Compile | Ctrl+S or Ctrl+Enter |
  | Download | Ctrl+D |
  | Zoom | Ctrl+− and Ctrl++ |

- The ☾/☀ button in the preview, or **Light theme** / **Dark theme** in the menu, switches the Doc's theme.

### Recommended Google Docs settings

Docs' typing helpers change LaTeX source. Turn these off under **Tools > Preferences**:

- Automatically capitalise words
- Use smart quotes
- Automatically detect lists
- Automatic substitution, e.g. `--` → `–`

Under **Tools > Spelling and grammar** you may also want to switch off the checks. They cannot be limited to prose, so they mark commands too.

## Limitations

- **Compiler:**
  - Only pdfLaTeX. There is no shell-escape, so `minted`, `pythontex` and external tools do not work.
  - No Biber.
- **Live updates:**
  - Google Docs gives scripts no "on edit" event, so the preview tab checks for changes every few seconds. Highlighting only updates while the preview is open, and browsers slow down background tabs.
  - The first colouring of a long document takes a while.
  - Recoloured lines lose bold, italic, underline and highlight colours, which LaTeX ignores anyway.
- **Sharing:** the preview needs the permissions in `appsscript.json` on first use. A public Google Workspace Marketplace listing would need Google's OAuth verification, because the Drive read-only scope is restricted.

## How it works

| Part | Runs on | Role |
| --- | --- | --- |
| `Code.gs` | Google's servers | Menus; serves the preview web app (`doGet`); collects the project's files (tabs, Drive files, images) for the compiler, sending only files that changed since the last compile |
| `Highlight.gs` | Google's servers | Theme and editor look; line-by-line LaTeX and BibTeX syntax highlighting |
| `preview.html` | Your browser | Runs pdfTeX/BibTeX via Siglum in a Web Worker, converts SVGs with svg2pdf.js, and shows the PDF with pdf.js |

## License

See [LICENSE](LICENSE).
