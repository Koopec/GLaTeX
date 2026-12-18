// ---------- Preview web app ----------
// The PDF preview is this script deployed as a web app (Deploy > New deployment > Web app,
// "Execute as: User accessing the web app"). It opens in its own browser tab as
// <web app URL>?doc=<document id>, reads the Doc itself, and compiles LaTeX in the browser
// (preview.html), so no sidebar has to stay open in the Doc.

function doGet(e) {
  var docId = e && e.parameter && e.parameter.doc;
  if (!docId) {
    return HtmlService.createHtmlOutput(
      '<p style="font-family:sans-serif">Open GLaTeX 2 from a Google Doc: Extensions &gt; GLaTeX 2 &gt; Open preview.</p>');
  }
  var doc = DocumentApp.openById(docId);   // also checks that the user can open the Doc
  var page = HtmlService.createTemplateFromFile('preview');
  page.docId = docId;
  page.fileName = doc.getName();
  return page.evaluate()
    .setTitle(doc.getName() + ' – GLaTeX 2')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// ---------- Project files for the in-browser compiler (preview.html) ----------
//
// A LaTeX project can be spread over:
//   * the tabs of this Doc: each tab is a file named after its title ("intro" -> intro.tex,
//     "refs.bib" -> refs.bib, "mystyle.sty" -> mystyle.sty). The main file is the first tab
//     that contains \documentclass.
//   * the Doc's Google Drive folder: \input{chapter2} also finds a Google Doc named
//     "chapter2" or "chapter2.tex", or an uploaded chapter2.tex file; likewise .bib/.sty/.cls
//     files and images (see below). Paths like \input{chapters/intro} look in subfolders.
// Files are found by following \input, \include, \subfile, \bibliography, \addbibresource,
// \usepackage, \documentclass and \includegraphics from the main file.

// .svg files are sent as they are; the browser converts them to PDF (pdfLaTeX cannot read SVG).
var GRAPHICS_EXTS = ['.pdf', '.png', '.jpg', '.jpeg', '.svg'];
var TEXT_EXTS = ['.tex', '.bib', '.sty', '.cls', '.bst', '.def', '.cfg', '.txt'];
var MAIN_FILE = 'glatex-main.tex';   // name of the main tab's text in the compiler

// Returns {
//   mainSource - text of the main tab, compiled as MAIN_FILE
//   mainLabel  - how to name the main tab in error messages (null for a single-tab Doc)
//   files      - { path: { version, text, data } } every other file the project uses:
//                text for source files, base64 data for images; both null when the browser
//                already has this version (known = { path: version } of its cache)
//   labels     - { path: 'Tab "intro"' / 'Doc "Chapter 2"' } for error messages
//   missing    - [{ kind: 'tex' | 'bib' | 'image', path }] referenced files that were not found
// }
function getProject(docId, known) {
  var doc = DocumentApp.openById(docId);
  var tabs = documentTabs(doc);
  var main = tabs[0];
  for (var i = 0; i < tabs.length; i++) {
    if (/\\documentclass\b/.test(stripComments(tabs[i].text))) { main = tabs[i]; break; }
  }
  var ctx = {
    docId: docId, known: known || {}, tabs: tabs, main: main,
    files: {}, labels: {}, missing: [], seen: {},
    folders: {},            // 'dir/' -> Drive folder (null = not found)
    inline: null,           // images pasted into the Doc, by alt text
    localStyles: null,      // .sty/.cls files in the Drive folder, by name
    graphicsPaths: graphicsPaths(main.text)   // folders from \graphicspath{{figures/}...}
  };
  ctx.labels[MAIN_FILE] = tabLabel(main);
  scanSource(ctx, main.text);
  return {
    mainSource: main.text,
    mainLabel: tabs.length > 1 ? tabLabel(main) : null,
    files: ctx.files, labels: ctx.labels, missing: ctx.missing
  };
}

// All document tabs, including nested ones, in the order they appear:
// [{ id (for the Docs API; null for a Doc without tabs), title, body, text }].
function documentTabs(doc) {
  var out = [];
  var walk = function (tabs) {
    tabs.forEach(function (tab) {
      if (tab.getType() === DocumentApp.TabType.DOCUMENT_TAB) {
        var body = tab.asDocumentTab().getBody();
        out.push({ id: tab.getId(), title: tab.getTitle().trim(), body: body, text: normalizeText(body.getText()) });
      }
      walk(tab.getChildTabs());
    });
  };
  walk(doc.getTabs());
  if (!out.length) out.push({ id: null, title: doc.getName(), body: doc.getBody(), text: normalizeText(doc.getBody().getText()) });
  return out;
}

function normalizeText(text) {
  return text
    .replace(/\u000b/g, '\n')   // Shift+Enter soft line breaks
    .replace(/\r\n?/g, '\n');
}

function tabLabel(tab) { return 'Tab "' + tab.title + '"'; }

function stripComments(source) {
  return source.replace(/(^|[^\\])%.*$/gm, '$1');
}

// File path a tab stands for: its title, plus .tex unless it already has a source extension.
function tabPath(tab) {
  return textExt(tab.title) ? tab.title : tab.title + '.tex';
}

function textExt(name) {
  var m = /\.[^.\/]+$/.exec(name);
  return m && TEXT_EXTS.indexOf(m[0].toLowerCase()) >= 0 ? m[0].toLowerCase() : '';
}

function withExt(name, ext) {
  name = name.trim().replace(/^\.\//, '');
  return textExt(name) ? name : name + ext;
}

// Every file a piece of LaTeX source refers to: [{ kind, path }].
function findRefs(source) {
  var text = stripComments(source);
  var refs = [];
  var add = function (kind, path) { if (path) refs.push({ kind: kind, path: path }); };
  var each = function (re, fn) { var m; while ((m = re.exec(text))) fn(m[1]); };
  var list = function (s) { return s.split(',').map(function (x) { return x.trim(); }).filter(String); };
  each(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g, function (n) { add('tex', withExt(n, '.tex')); });
  each(/\\bibliography\s*\{([^}]+)\}/g, function (n) {
    list(n).forEach(function (b) { add('bib', withExt(b, '.bib')); });
  });
  each(/\\addbibresource\s*(?:\[[^\]]*\]\s*)?\{([^}]+)\}/g, function (n) { add('bib', withExt(n, '.bib')); });
  each(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{([^}]+)\}/g, function (n) {
    list(n).forEach(function (p) { add('sty', withExt(p, '.sty')); });
  });
  each(/\\documentclass\s*(?:\[[^\]]*\]\s*)?\{([^}]+)\}/g, function (n) { add('cls', withExt(n, '.cls')); });
  findGraphicsRefs(source).forEach(function (n) { add('image', n); });
  return refs;
}

// Follow the references in a source text, adding the files found to ctx.files.
function scanSource(ctx, source) {
  scanRefs(ctx, findRefs(source));
}

function scanRefs(ctx, refs) {
  refs.forEach(function (ref) {
    var key = ref.kind + ':' + ref.path;
    if (ctx.seen[key]) return;
    ctx.seen[key] = true;
    if (ref.kind === 'image') return addImage(ctx, ref.path, ref.quiet);
    var found = findTab(ctx, ref.path) || findDriveText(ctx, ref);
    if (!found) {
      // .sty/.cls not in the project are TeX Live packages; only report our own files.
      if (ref.kind === 'tex' || ref.kind === 'bib' || ref.path.indexOf('/') >= 0) ctx.missing.push(ref);
      return;
    }
    if (ctx.files[found.path]) return;
    ctx.labels[found.path] = found.label;
    var cached = found.version !== null && ctx.known[found.path] === found.version;
    var text = cached ? null : found.text();
    ctx.files[found.path] = { version: found.version, text: text, data: null };
    if (ref.kind === 'bib') return;
    var nested = nestedRefs(found, text);
    if (/\.(sty|cls)$/.test(found.path)) {
      // Packages often reference optional files (a logo per language, ...): use them if they
      // exist, but don't report them as missing.
      nested = nested.map(function (r) { return { kind: r.kind, path: r.path, quiet: true }; });
    }
    scanRefs(ctx, nested);
  });
}

// References inside a file. For an unchanged Drive file they come from the cache, so the
// file is not opened again on every compile.
function nestedRefs(found, text) {
  var cache = found.version !== null ? CacheService.getUserCache() : null;
  var key = cache ? 'glatex-refs:' + found.version : null;
  if (text === null && cache) {
    var hit = cache.get(key);
    if (hit) return JSON.parse(hit);
  }
  var refs = findRefs(text !== null ? text : found.text());
  if (cache) {
    try { cache.put(key, JSON.stringify(refs), 21600); } catch (e) { /* value too large: skip */ }
  }
  return refs;
}

function findTab(ctx, path) {
  for (var i = 0; i < ctx.tabs.length; i++) {
    var tab = ctx.tabs[i];
    if (tab !== ctx.main && tabPath(tab) === path) {
      return { path: path, label: tabLabel(tab), version: null,   // tabs are always sent
               text: function () { return tab.text; } };
    }
  }
  return null;
}

// A source file in the Doc's Drive folder: a Google Doc named "x" or "x.tex", or a file "x.tex".
function findDriveText(ctx, ref) {
  var slash = ref.path.lastIndexOf('/');
  var dir = slash >= 0 ? ref.path.slice(0, slash + 1) : '';
  var name = ref.path.slice(slash + 1);
  var bare = name.slice(0, -textExt(name).length);

  if ((ref.kind === 'sty' || ref.kind === 'cls') && !dir) {
    // A plain \usepackage{name} is mostly a TeX Live package: look for a local copy with one
    // search of the main folder instead of one per package. A name with a folder
    // (\usepackage{styles/mine}) is always a project file and is looked up below.
    var styles = localStyles(ctx);
    return styles[name] ? driveText(ctx, styles[name], ref.path) : null;
  }
  var folder = driveFolder(ctx, dir);
  if (!folder) return null;
  var names = [name, bare];
  for (var n = 0; n < names.length; n++) {
    var matches = byName(folder.getFilesByName(names[n]), names[n]);
    for (var f = 0; f < matches.length; f++) {
      var file = matches[f];
      if (file.getId() === ctx.docId) continue;
      var mime = file.getMimeType();
      if (mime === MimeType.GOOGLE_DOCS || (names[n] === name && mime.indexOf('application/vnd.google-apps') !== 0)) {
        return driveText(ctx, file, ref.path);
      }
    }
  }
  return null;
}

function driveText(ctx, file, path) {
  var isDoc = file.getMimeType() === MimeType.GOOGLE_DOCS;
  return {
    path: path,
    label: (isDoc ? 'Doc "' : 'File "') + file.getName() + '"',
    version: file.getId() + ':' + file.getLastUpdated().getTime(),
    text: function () {
      if (!isDoc) return normalizeText(file.getBlob().getDataAsString('UTF-8'));
      return documentTabs(DocumentApp.openById(file.getId()))[0].text;
    }
  };
}

function localStyles(ctx) {
  if (ctx.localStyles) return ctx.localStyles;
  ctx.localStyles = {};
  var folder = driveFolder(ctx, '');
  if (!folder) return ctx.localStyles;
  var it = folder.searchFiles("title contains '.sty' or title contains '.cls'");
  while (it.hasNext()) {
    var file = it.next();
    ctx.localStyles[file.getName()] = file;
  }
  return ctx.localStyles;
}

// Drive matches names without regard to case, so getFilesByName('combinedShare.png') also
// returns combinedshare.png. TeX (on Linux, Overleaf) is case-sensitive: put exact matches
// first, and other-case matches after them (for projects that relied on Windows/macOS).
function byName(iterator, name) {
  var exact = [], other = [];
  while (iterator.hasNext()) {
    var item = iterator.next();
    (item.getName() === name ? exact : other).push(item);
  }
  return exact.concat(other);
}

// The Drive folder for a path prefix like 'chapters/figures/' ('' = the Doc's own folder).
function driveFolder(ctx, dir) {
  if (dir in ctx.folders) return ctx.folders[dir];
  var folder;
  if (!dir) {
    var parents = DriveApp.getFileById(ctx.docId).getParents();
    folder = parents.hasNext() ? parents.next() : null;   // e.g. a Doc shared with you has none
  } else {
    var parts = dir.slice(0, -1).split('/');
    var name = parts.pop();
    var parent = driveFolder(ctx, parts.length ? parts.join('/') + '/' : '');
    var sub = parent && name !== '.' ? byName(parent.getFoldersByName(name), name) : [];
    folder = name === '.' ? parent : (sub[0] || null);
  }
  ctx.folders[dir] = folder;
  return folder;
}

// Images are looked up, in this order:
//   1. images inserted in any tab of the Doc whose alt text is the name ("plot" or "plot.png")
//   2. files in the Doc's Drive folder, e.g. \includegraphics{figures/plot} finds
//      figures/plot.pdf|png|jpg|jpeg|svg next to the Doc; Google Drawings are exported as PDF.
function addImage(ctx, ref, quiet) {
  if (ctx.inline === null) {
    ctx.inline = {};
    ctx.tabs.forEach(function (tab) {
      var images = inlineImages(tab.body);
      for (var k in images) if (!(k in ctx.inline)) ctx.inline[k] = images[k];
    });
  }
  var found = findInlineImage(ctx.inline, ref) || findDriveImage(ctx, ref);
  // Like LaTeX, also try the \graphicspath folders (only for names without a folder).
  for (var g = 0; !found && ref.indexOf('/') < 0 && g < ctx.graphicsPaths.length; g++) {
    found = findDriveImage(ctx, ctx.graphicsPaths[g] + ref);
  }
  if (!found) { if (!quiet) ctx.missing.push({ kind: 'image', path: ref }); return; }
  var version = found.version();
  ctx.files[found.path] = {
    version: version, text: null,
    data: ctx.known[found.path] === version ? null : Utilities.base64Encode(found.blob().getBytes())
  };
}

// Folders from \graphicspath{{figures/}{img/}}, as 'figures/', 'img/'.
// Also \svgpath{{svgs/}} of the svg package.
function graphicsPaths(source) {
  var dirs = [], m, d;
  var cmd = /\\(?:graphicspath|svgpath)\s*\{((?:\s*\{[^}]*\})*)\s*\}/g, text = stripComments(source);
  while ((m = cmd.exec(text))) {
    var re = /\{([^}]*)\}/g;
    while ((d = re.exec(m[1]))) {
      var dir = d[1].trim().replace(/^\.\//, '');
      if (dir && dir !== './') dir = /\/$/.test(dir) ? dir : dir + '/';
      if (dir && dir !== './' && dirs.indexOf(dir) < 0) dirs.push(dir);
    }
  }
  return dirs;
}

// Names used in \includegraphics[...]{name} and \includesvg[...]{name} (svg package; the name
// means name.svg), ignoring commented-out lines. Names built from macros
// (\includegraphics{logo-\languagename}) cannot be resolved here and are skipped.
function findGraphicsRefs(source) {
  var text = stripComments(source);
  var re = /\\include(graphics|svg)\s*(?:\[[^\]]*\]\s*)?\{([^}]+)\}/g;
  var refs = [], m;
  while ((m = re.exec(text))) {
    var ref = m[2].trim();
    if (!ref || /[\\#]/.test(ref)) continue;
    if (m[1] === 'svg' && !/\.svg$/i.test(ref)) ref += '.svg';
    if (refs.indexOf(ref) < 0) refs.push(ref);
  }
  return refs;
}

function graphicsExt(name) {
  var m = /\.[^.\/]+$/.exec(name);
  return m && GRAPHICS_EXTS.indexOf(m[0].toLowerCase()) >= 0 ? m[0].toLowerCase() : '';
}

function stripGraphicsExt(name) {
  var ext = graphicsExt(name);
  return ext ? name.slice(0, -ext.length) : name;
}

// Images inserted in the Doc, keyed by their alt text without extension.
function inlineImages(body) {
  var map = {};
  body.getImages().forEach(function (img) {
    var alt = (img.getAltDescription() || img.getAltTitle() || '').trim();
    if (alt) map[stripGraphicsExt(alt)] = img;
  });
  return map;
}

function findInlineImage(inline, ref) {
  var img = inline[stripGraphicsExt(ref)];
  if (!img) return null;
  var blob = img.getBlob();
  var type = blob.getContentType();
  if (type !== 'image/png' && type !== 'image/jpeg') blob = blob.getAs('image/png');
  var ext = blob.getContentType() === 'image/jpeg' ? '.jpg' : '.png';
  var path = graphicsExt(ref) ? ref : ref + ext;
  return {
    path: path,
    blob: function () { return blob; },
    version: function () {
      return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, blob.getBytes()));
    }
  };
}

function findDriveImage(ctx, ref) {
  var slash = ref.lastIndexOf('/');
  var dir = slash >= 0 ? ref.slice(0, slash + 1).replace(/^\.\//, '') : '';
  var name = ref.slice(slash + 1);
  var folder = driveFolder(ctx, dir);
  if (!folder) return null;
  var candidates = graphicsExt(name) ? [name]
    : GRAPHICS_EXTS.map(function (e) { return name + e; }).concat([name]);
  for (var c = 0; c < candidates.length; c++) {
    var matches = byName(folder.getFilesByName(candidates[c]), candidates[c]);
    for (var f = 0; f < matches.length; f++) {
      var file = matches[f];
      var found = driveImage(file, dir + candidates[c]);
      if (found) return found;
    }
  }
  return null;
}

function driveImage(file, path) {
  var mime = file.getMimeType();
  var version = function () { return file.getId() + ':' + file.getLastUpdated().getTime(); };
  if (mime === MimeType.GOOGLE_DRAWINGS) {
    return { path: stripGraphicsExt(path) + '.pdf', version: version,
             blob: function () { return file.getAs(MimeType.PDF); } };
  }
  if (mime === MimeType.PDF || mime === MimeType.PNG || mime === MimeType.JPEG || mime === 'image/svg+xml') {
    return { path: path, version: version, blob: function () { return file.getBlob(); } };
  }
  return null;
}

// The web app's address, from Deploy > Manage deployments > Web app URL (ends in /exec).
// A /dev address (Deploy > Test deployments) also works, but only for people who can edit
// this script, and it always runs the latest saved code instead of a deployed version.
var WEB_APP_URL = 'https://script.google.com/macros/s/AKfycby0oKVIoO8IxD956RFNEv2_rieTBRRn__kYLmaiNxNV/dev';

// Menu item: open the preview tab for the current Doc.
function openPreview() {
  var ui = DocumentApp.getUi();
  var appUrl = WEB_APP_URL;
  if (!/\/(exec|dev)$/.test(appUrl)) {
    ui.alert('GLaTeX 2 preview address missing',
      'In the Apps Script editor open Deploy > Manage deployments, copy the Web app URL ' +
      '(ending in /exec) and paste it into WEB_APP_URL in Code.gs.', ui.ButtonSet.OK);
    return;
  }
  var url = appUrl + '?doc=' + encodeURIComponent(DocumentApp.getActiveDocument().getId());
  // A tiny dialog opens the tab and closes itself. If the browser blocks the automatic
  // pop-up, the user clicks the link instead (a click is always allowed).
  var html =
    '<div style="font-family:sans-serif;font-size:14px;text-align:center;padding-top:8px">' +
    '<a id="go" href="' + url + '" target="_blank" ' +
    'style="display:inline-block;padding:8px 16px;background:#333;color:#fff;border-radius:16px;text-decoration:none">' +
    'Open GLaTeX 2 preview</a></div>' +
    '<script>' +
    'var go = document.getElementById("go");' +
    'go.onclick = function () { setTimeout(function () { google.script.host.close(); }, 300); };' +
    'if (window.open(go.href, "_blank")) google.script.host.close();' +
    '</script>';
  ui.showModalDialog(HtmlService.createHtmlOutput(html).setWidth(260).setHeight(70), 'GLaTeX 2');
}







// Menu item: give every tab the code-editor look (keeping the current theme), then open the
// preview tab, which colours the LaTeX and keeps the colours up to date while it is open.
function startGLaTeX() {
  var docId = DocumentApp.getActiveDocument().getId();
  setTheme(docId, getTheme(docId));
  resetHighlight(docId);
  openPreview();
}

// Symbol Dictionary / LaTeX Environments menus: insert text at the cursor. Commands get the
// theme's command colour right away; the preview tab recolours the line properly anyway.
function insertCommand(text) {
  var doc = DocumentApp.getActiveDocument();
  var inserted = insertAtCursor(doc, text);
  if (inserted) inserted.setForegroundColor(THEMES[getTheme(doc.getId())].command);
}

function insertEnvironment(text) {
  insertAtCursor(DocumentApp.getActiveDocument(), text);
}

function insertAtCursor(doc, text) {
  var cursor = doc.getCursor();
  var inserted = cursor ? cursor.insertText(text) : null;
  if (!inserted) {
    DocumentApp.getUi().alert('Click where the text should go first (without selecting text), then choose the menu item again.');
  }
  return inserted;
}

function symbolDict915() { insertCommand("\\Gamma"); }
function symbolDict916() { insertCommand("\\Delta"); }
function symbolDict920() { insertCommand("\\Theta"); }
function symbolDict923() { insertCommand("\\Lambda"); }
function symbolDict926() { insertCommand("\\Xi"); }
function symbolDict928() { insertCommand("\\Pi"); }
function symbolDict931() { insertCommand("\\Sigma"); }
function symbolDict933() { insertCommand("\\Upsilon"); }
function symbolDict934() { insertCommand("\\Phi"); }
function symbolDict936() { insertCommand("\\Psi"); }
function symbolDict937() { insertCommand("\\Omega"); }
function symbolDict945() { insertCommand("\\alpha"); }
function symbolDict946() { insertCommand("\\beta"); }
function symbolDict947() { insertCommand("\\gamma"); }
function symbolDict948() { insertCommand("\\delta"); }
function symbolDict949() { insertCommand("\\epsilon"); }
function symbolDict950() { insertCommand("\\zeta"); }
function symbolDict951() { insertCommand("\\eta"); }
function symbolDict952() { insertCommand("\\theta"); }
function symbolDict953() { insertCommand("\\iota"); }
function symbolDict954() { insertCommand("\\kappa"); }
function symbolDict955() { insertCommand("\\lambda"); }
function symbolDict956() { insertCommand("\\mu"); }
function symbolDict957() { insertCommand("\\nu"); }
function symbolDict958() { insertCommand("\\xi"); }
function symbolDict960() { insertCommand("\\pi"); }
function symbolDict961() { insertCommand("\\rho"); }
function symbolDict963() { insertCommand("\\sigma"); }
function symbolDict964() { insertCommand("\\tau"); }
function symbolDict965() { insertCommand("\\upsilon"); }
function symbolDict966() { insertCommand("\\phi"); }
function symbolDict967() { insertCommand("\\chi"); }
function symbolDict968() { insertCommand("\\psi"); }
function symbolDict969() { insertCommand("\\omega"); }
function symbolDict8592() { insertCommand("\\leftarrow"); }
function symbolDict8593() { insertCommand("\\uparrow"); }
function symbolDict8594() { insertCommand("\\rightarrow"); }
function symbolDict8595() { insertCommand("\\downarrow"); }
function symbolDict8596() { insertCommand("\\leftrightarrow"); }
function symbolDict8597() { insertCommand("\\updownarrow"); }
function symbolDict8598() { insertCommand("\\nwarrow"); }
function symbolDict8599() { insertCommand("\\nearrow"); }
function symbolDict8600() { insertCommand("\\searrow"); }
function symbolDict8601() { insertCommand("\\swarrow"); }
function symbolDict8656() { insertCommand("\\Leftarrow"); }
function symbolDict8657() { insertCommand("\\Uparrow"); }
function symbolDict8658() { insertCommand("\\Rightarrow"); }
function symbolDict8659() { insertCommand("\\Downarrow"); }
function symbolDict8660() { insertCommand("\\Leftrightarrow"); }
function symbolDict8661() { insertCommand("\\Updownarrow"); }
function symbolDict8652() { insertCommand("\\rightleftharpoons"); }
function symbolDict8734() { insertCommand("\\infty"); }
function symbolDict8704() { insertCommand("\\forall"); }
function symbolDict8706() { insertCommand("\\partial"); }
function symbolDict8707() { insertCommand("\\exists"); }
function symbolDict8708() { insertCommand("\\nexists"); }
function symbolDict8709() { insertCommand("\\varnothing"); }
function symbolDict8710() { insertCommand("\\triangle"); }
function symbolDict8711() { insertCommand("\\nabla"); }
function symbolDict8712() { insertCommand("\\in"); }
function symbolDict8713() { insertCommand("\\notin"); }
function symbolDict8719() { insertCommand("\\prod"); }
function symbolDict8721() { insertCommand("\\sum"); }
function symbolDict8730() { insertCommand("\\sqrt{}"); }
function symbolDict8747() { insertCommand("\\int"); }
function symbolDict8748() { insertCommand("\\iint"); }
function symbolDict8749() { insertCommand("\\iiint"); }
function symbolDict8750() { insertCommand("\\oint"); }
function symbolDict8751() { insertCommand("\\oiint"); }
function symbolDict8752() { insertCommand("\\oiiint"); }
function symbolDict8764() { insertCommand("\\tilde"); }
function symbolDictlim() { insertCommand("\\lim"); }
function symbolDict8723() { insertCommand("\\pm"); }
function symbolDict8743() { insertCommand("\\wedge"); }
function symbolDict8744() { insertCommand("\\vee"); }
function symbolDict8745() { insertCommand("\\cap"); }
function symbolDict8746() { insertCommand("\\cup"); }
function symbolDict247() { insertCommand("\\div"); }
function symbolDict215() { insertCommand("\\times"); }
function symbolDict8773() { insertCommand("\\cong"); }
function symbolDict8801() { insertCommand("\\equiv"); }
function symbolDict8804() { insertCommand("\\leq"); }
function symbolDict8805() { insertCommand("\\geq"); }
function symbolDict8834() { insertCommand("\\subset"); }
function symbolDict8835() { insertCommand("\\supset"); }
function symbolDict8838() { insertCommand("\\subseteq"); }
function symbolDict8839() { insertCommand("\\supseteq"); }
function symbolDict8853() { insertCommand("\\oplus"); }
function symbolDict8855() { insertCommand("\\otimes"); }

function envArray() { insertEnvironment("\\begin{array}{}\n\n\\end{array}"); }
function envCenter() { insertEnvironment("\\begin{center}\n\n\\end{center}"); }
function envDesc() { insertEnvironment("\\begin{description}\n\\item\n\\end{description}"); }
function envEnum() { insertEnvironment("\\begin{enumerate}\n\\item\n\\end{enumerate}"); }
function envEqnArray() { insertEnvironment("\\begin{eqnarray}\n\n\\end{eqnarray}"); }
function envEqn() { insertEnvironment("\\begin{equation}\n\n\\end{equation}"); }
function envEqns() { insertEnvironment("\\begin{equation*}\n\n\\end{equation*}"); }
function envFig() { insertEnvironment("\\begin{figure}[]\n\n\\end{figure}"); }
function envFlushL() { insertEnvironment("\\begin{flushleft}\n\n\\end{flushleft}"); }
function envFlushR() { insertEnvironment("\\begin{flushright}\n\n\\end{flushright}"); }
function envItem() { insertEnvironment("\\begin{itemize}\n\n\\end{itemize}"); }
function envList() { insertEnvironment("\\begin{list}{}{}\n\n\\end{list}"); }
function envMiniPage() { insertEnvironment("\\begin{minipage}[]{}\n\n\\end{minipage}"); }
function envPic() { insertEnvironment("\\begin{picture}(,)(,)\n\n\\end{picture}"); }
function envQuotation() { insertEnvironment("\\begin{quotation}\n\n\\end{quotation}"); }
function envQuote() { insertEnvironment("\\begin{quote}\n\n\\end{quote}"); }
function envTabbing() { insertEnvironment("\\begin{tabbing}\n\n\\end{tabbing}"); }
function envTable() { insertEnvironment("\\begin{table}[]\n\n\\end{table}"); }
function envTabular() { insertEnvironment("\\begin{tabular}[]{}\n\n\\end{tabular}"); }
function envTabulars() { insertEnvironment("\\begin{tabular*}{}[]{}\n\n\\end{tabular*}"); }
function envBib() { insertEnvironment("\\begin{thebibliography}{}\n\\bibitem[]{}\n\\end{thebibliography}"); }
function envTheorem() { insertEnvironment("\\begin{theorem}\n\n\\end{theorem}"); }
function envTitlePage() { insertEnvironment("\\begin{titlepage}\n\n\\end{titlepage}"); }
function envVerbatim() { insertEnvironment("\\begin{verbatim}\n\n\\end{verbatim}"); }
function envVerse() { insertEnvironment("\\begin{verse}\n\n\\end{verse}"); }

function onOpen(e) {
  var ui = DocumentApp.getUi();
  var i;
  var greeks = ui.createMenu("Greek letters");
  var greeksUpper = ui.createMenu("Upper Case");
  var greeksLower = ui.createMenu("Lower Case");
  var arrows = ui.createMenu("Arrows");
  var miscellaneous = ui.createMenu("Miscellaneous");
  var relations = ui.createMenu("Relations");
  greeksUpper.addItem(String.fromCharCode(915), "symbolDict915");
  greeksUpper.addItem(String.fromCharCode(916), "symbolDict916");
  greeksUpper.addItem(String.fromCharCode(920), "symbolDict920");
  greeksUpper.addItem(String.fromCharCode(923), "symbolDict923");
  greeksUpper.addItem(String.fromCharCode(926), "symbolDict926");
  greeksUpper.addItem(String.fromCharCode(928), "symbolDict928");
  greeksUpper.addItem(String.fromCharCode(931), "symbolDict931");
  greeksUpper.addItem(String.fromCharCode(933), "symbolDict933");
  greeksUpper.addItem(String.fromCharCode(934), "symbolDict934");
  greeksUpper.addItem(String.fromCharCode(936), "symbolDict936");
  greeksUpper.addItem(String.fromCharCode(937), "symbolDict937");
  for (i = 945; i <= 969; i++) {
    if (i == 962 || i == 959)
      continue;
    greeksLower.addItem(String.fromCharCode(i), "symbolDict" + i);
  }
  greeks.addSubMenu(greeksUpper).addSubMenu(greeksLower);
  for (i = 8592; i <= 8601; i++) {
    arrows.addItem(String.fromCharCode(i), "symbolDict" + i);
  }
  for (i = 8656; i <= 8661; i++) {
    arrows.addItem(String.fromCharCode(i), "symbolDict" + i);
  }
  arrows.addItem(String.fromCharCode(8652), "symbolDict8652");
  miscellaneous.addItem(String.fromCharCode(8734), "symbolDict8734");
  miscellaneous.addItem(String.fromCharCode(8704), "symbolDict8704");
  miscellaneous.addItem(String.fromCharCode(8706), "symbolDict8706");
  miscellaneous.addItem(String.fromCharCode(8707), "symbolDict8707");
  miscellaneous.addItem(String.fromCharCode(8708), "symbolDict8708");
  miscellaneous.addItem(String.fromCharCode(8709), "symbolDict8709");
  miscellaneous.addItem(String.fromCharCode(8710), "symbolDict8710");
  miscellaneous.addItem(String.fromCharCode(8711), "symbolDict8711");
  miscellaneous.addItem(String.fromCharCode(8712), "symbolDict8712");
  miscellaneous.addItem(String.fromCharCode(8713), "symbolDict8713");
  miscellaneous.addItem(String.fromCharCode(8719), "symbolDict8719");
  miscellaneous.addItem(String.fromCharCode(8721), "symbolDict8721");
  miscellaneous.addItem(String.fromCharCode(8730), "symbolDict8730");
  miscellaneous.addItem(String.fromCharCode(8747), "symbolDict8747");
  miscellaneous.addItem(String.fromCharCode(8748), "symbolDict8748");
  miscellaneous.addItem(String.fromCharCode(8749), "symbolDict8749");
  miscellaneous.addItem(String.fromCharCode(8750), "symbolDict8750");
  miscellaneous.addItem(String.fromCharCode(8751), "symbolDict8751");
  miscellaneous.addItem(String.fromCharCode(8752), "symbolDict8752");
  miscellaneous.addItem(String.fromCharCode(8764), "symbolDict8764");
  miscellaneous.addItem("lim", "symbolDictlim");
  relations.addItem(String.fromCharCode(8723), "symbolDict8723");
  relations.addItem(String.fromCharCode(247), "symbolDict247");
  relations.addItem(String.fromCharCode(215), "symbolDict215");
  relations.addItem(String.fromCharCode(8743), "symbolDict8743");
  relations.addItem(String.fromCharCode(8744), "symbolDict8744");
  relations.addItem(String.fromCharCode(8745), "symbolDict8745");
  relations.addItem(String.fromCharCode(8746), "symbolDict8746");
  relations.addItem(String.fromCharCode(8773), "symbolDict8773");
  relations.addItem(String.fromCharCode(8801), "symbolDict8801");
  relations.addItem(String.fromCharCode(8804), "symbolDict8804");
  relations.addItem(String.fromCharCode(8805), "symbolDict8805");
  relations.addItem(String.fromCharCode(8834), "symbolDict8834");
  relations.addItem(String.fromCharCode(8835), "symbolDict8835");
  relations.addItem(String.fromCharCode(8838), "symbolDict8838");
  relations.addItem(String.fromCharCode(8839), "symbolDict8839");
  relations.addItem(String.fromCharCode(8853), "symbolDict8853");
  relations.addItem(String.fromCharCode(8855), "symbolDict8855");
  var symDict = ui.createMenu("Symbol Dictionary").addSubMenu(greeks).addSubMenu(arrows).addSubMenu(miscellaneous).addSubMenu(relations);

  var envs = ui.createMenu("LaTeX Environments");
  envs.addItem("array", "envArray");
  envs.addItem("center", "envCenter");
  envs.addItem("description", "envDesc");
  envs.addItem("enumerate", "envEnum");
  envs.addItem("eqnarray", "envEqnArray");
  envs.addItem("equation", "envEqn");
  envs.addItem("equation*", "envEqns");
  envs.addItem("figure", "envFig");
  envs.addItem("flushleft", "envFlushL");
  envs.addItem("flushright", "envFlushR");
  envs.addItem("itemize", "envItem");
  envs.addItem("list", "envList");
  envs.addItem("minipage", "envMiniPage");
  envs.addItem("picture", "envPic");
  envs.addItem("quotation", "envQuotation");
  envs.addItem("quote", "envQuote");
  envs.addItem("tabbing", "envTabbing");
  envs.addItem("table", "envTable");
  envs.addItem("tabular", "envTabular");
  envs.addItem("tabular*", "envTabulars");
  envs.addItem("thebibliography", "envBib");
  envs.addItem("theorem", "envTheorem");
  envs.addItem("titlepage", "envTitlePage");
  envs.addItem("verbatim", "envVerbatim");
  envs.addItem("verse", "envVerse");
  ui.createAddonMenu().addItem('Start GLaTeX 2', 'startGLaTeX').addItem('Open preview', 'openPreview').addSeparator().addItem('Light theme', 'lightTheme').addItem('Dark theme', 'darkTheme').addSeparator().addSubMenu(symDict).addSubMenu(envs).addToUi();
}

function onInstall(e) {
  onOpen(e);
}
