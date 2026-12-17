// ---------- Preview web app ----------
// The PDF preview is this script deployed as a web app (Deploy > New deployment > Web app,
// "Execute as: User accessing the web app"). It opens in its own browser tab as
// <web app URL>?doc=<document id>, reads the Doc itself, and compiles LaTeX in the browser
// (preview.html), so no sidebar has to stay open in the Doc.

function doGet(e) {
  var docId = e && e.parameter && e.parameter.doc;
  if (!docId) {
    return HtmlService.createHtmlOutput(
      '<p style="font-family:sans-serif">Open GLaTeX from a Google Doc: Extensions &gt; GLaTeX &gt; Open preview.</p>');
  }
  var doc = DocumentApp.openById(docId);   // also checks that the user can open the Doc
  var page = HtmlService.createTemplateFromFile('preview');
  page.docId = docId;
  page.fileName = doc.getName();
  return page.evaluate()
    .setTitle(doc.getName() + ' – GLaTeX')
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

// All document tabs, including nested ones, in the order they appear.
function documentTabs(doc) {
  var out = [];
  var walk = function (tabs) {
    tabs.forEach(function (tab) {
      if (tab.getType() === DocumentApp.TabType.DOCUMENT_TAB) {
        var body = tab.asDocumentTab().getBody();
        out.push({ title: tab.getTitle().trim(), body: body, text: normalizeText(body.getText()) });
      }
      walk(tab.getChildTabs());
    });
  };
  walk(doc.getTabs());
  if (!out.length) out.push({ title: doc.getName(), body: doc.getBody(), text: normalizeText(doc.getBody().getText()) });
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
    ui.alert('GLaTeX preview address missing',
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
    'Open GLaTeX preview</a></div>' +
    '<script>' +
    'var go = document.getElementById("go");' +
    'go.onclick = function () { setTimeout(function () { google.script.host.close(); }, 300); };' +
    'if (window.open(go.href, "_blank")) google.script.host.close();' +
    '</script>';
  ui.showModalDialog(HtmlService.createHtmlOutput(html).setWidth(260).setHeight(70), 'GLaTeX');
}

function setupPage() {
  // Only change the look; never rewrite the text (blank lines are paragraph breaks in LaTeX).
  var body = DocumentApp.getActiveDocument().getBody();
  body.editAsText().setFontSize(10);
  body.editAsText().setFontFamily('Georgia');
  body.setMarginTop(10);
  body.setMarginBottom(10);
  body.setMarginLeft(10);
  body.setMarginRight(10);
}

function auth() {
  return ScriptApp.getOAuthToken();
}

function colorSyntax() {
  var body = DocumentApp.getActiveDocument().getBody();
  var text = body.getText(); DocumentApp.getActiveDocument().get
  var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262';
  var colorEqn = {}; colorEqn[DocumentApp.Attribute.FOREGROUND_COLOR] = '#008000';
  var colorCmt = {}; colorCmt[DocumentApp.Attribute.FOREGROUND_COLOR] = '#DC143C';
  var colorCurly = {}; colorCurly[DocumentApp.Attribute.FOREGROUND_COLOR] = '#C4820F';
  var startCmd = -1;
  var startEqn = -1;
  var startCmt = -1;
  var i;
  for (i=0; i<text.length; ++i) {
    if (text[i] == '\\') {
      if (startCmd == -1) {
        startCmd = i;
      }
    } else if (text[i] == '{') {
      if (startCmd != -1) {
        body.editAsText().setAttributes(startCmd, i - 1, colorCmd);
        startCmd = -1;
      }
      body.editAsText().setAttributes(i, i, colorCurly);
    } else if (text[i] == '}') {
      body.editAsText().setAttributes(i, i, colorCurly);
    } else if (text[i] == "$") {
      if (startEqn != -1) {
        body.editAsText().setAttributes(startEqn, i + 1, colorEqn);
        startEqn = -1;
      } else {
        startEqn = i;
      }
    } else if (text[i] == "%") {
      startCmt = i;
    }  else if (text[i] == "\n") {
      if (startCmt != -1) {
        body.editAsText().setAttributes(startCmt, i - 1, colorCmt);
        startCmt =-1;
      } else if (startCmd != -1) {
        body.editAsText().setAttributes(startCmd, i - 1, colorCmd);
        startCmd = -1;
      }
    } else if (text[i] == ' '
            || text[i] == '\f'
            || text[i] == '\r'
            || text[i] == '\t'
            || text[i] == '\v') {
      if (startCmd != -1) {
        body.editAsText().setAttributes(startCmd, i - 1, colorCmd);
        startCmd = -1;
      }
    } else if (!/^[a-zA-Z]$/.test(text[i])) {
      if (startCmd != -1) {
        body.editAsText().setAttributes(startCmd, i - 1, colorCmd);
        startCmd = -1;
      }
    }
  }
}

function findInPDF() {
  var cursorText = DocumentApp.getActiveDocument().getCursor().getSurroundingText().getText();
  var body = DocumentApp.getActiveDocument().getBody().getParagraphs();
  var lineNumber = 0;
  for (lineNumber = 0; lineNumber < body.length; lineNumber++) {
    par = body[lineNumber].getText();
    if (par == cursorText) {
      break;
    }
  }
  return lineNumber;
}

function highlightLine(lineNumber) {
  var line = Number(lineNumber) - 1;
  var doc = DocumentApp.getActiveDocument();
  doc.setCursor(doc.newPosition(doc.getBody().getParagraphs()[line], 0));
  return doc.getBody().getParagraphs()[line].editAsText().setBackgroundColor("#FFFF00");
}

function unhighlightLine(lineNumber) {
  var line = Number(lineNumber) - 1;
  var doc = DocumentApp.getActiveDocument();
  return doc.getBody().getParagraphs()[line].editAsText().setBackgroundColor(null);
}

function startGLaTeX() {
  setupPage();
  // colorSyntax();
  openPreview();
}

function symbolDict915(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Gamma").setAttributes(colorCmd);}
function symbolDict916(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Delta").setAttributes(colorCmd);}
function symbolDict920(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Theta").setAttributes(colorCmd);}
function symbolDict923(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Lambda").setAttributes(colorCmd);}
function symbolDict926(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Xi").setAttributes(colorCmd);}
function symbolDict928(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Pi").setAttributes(colorCmd);}
function symbolDict931(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Sigma").setAttributes(colorCmd);}
function symbolDict933(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Upsilon").setAttributes(colorCmd);}
function symbolDict934(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Phi").setAttributes(colorCmd);}
function symbolDict936(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Psi").setAttributes(colorCmd);}
function symbolDict937(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Omega").setAttributes(colorCmd);}
function symbolDict945(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\alpha").setAttributes(colorCmd);}
function symbolDict946(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\beta").setAttributes(colorCmd);}
function symbolDict947(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\gamma").setAttributes(colorCmd);}
function symbolDict948(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\delta").setAttributes(colorCmd);}
function symbolDict949(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\epsilon").setAttributes(colorCmd);}
function symbolDict950(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\zeta").setAttributes(colorCmd);}
function symbolDict951(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\eta").setAttributes(colorCmd);}
function symbolDict952(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\theta").setAttributes(colorCmd);}
function symbolDict953(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\iota").setAttributes(colorCmd);}
function symbolDict954(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\kappa").setAttributes(colorCmd);}
function symbolDict955(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\lambda").setAttributes(colorCmd);}
function symbolDict956(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\mu").setAttributes(colorCmd);}
function symbolDict957(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\nu").setAttributes(colorCmd);}
function symbolDict958(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\xi").setAttributes(colorCmd);}
function symbolDict960(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\pi").setAttributes(colorCmd);}
function symbolDict961(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\rho").setAttributes(colorCmd);}
function symbolDict963(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\sigma").setAttributes(colorCmd);}
function symbolDict964(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\tau").setAttributes(colorCmd);}
function symbolDict965(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\upsilon").setAttributes(colorCmd);}
function symbolDict966(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\phi").setAttributes(colorCmd);}
function symbolDict967(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\chi").setAttributes(colorCmd);}
function symbolDict968(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\psi").setAttributes(colorCmd);}
function symbolDict969(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\omega").setAttributes(colorCmd);}
function symbolDict8592(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\leftarrow").setAttributes(colorCmd);}
function symbolDict8593(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\uparrow").setAttributes(colorCmd);}
function symbolDict8594(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\rightarrow").setAttributes(colorCmd);}
function symbolDict8595(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\downarrow").setAttributes(colorCmd);}
function symbolDict8596(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\leftrightarrow").setAttributes(colorCmd);}
function symbolDict8597(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\updownarrow").setAttributes(colorCmd);}
function symbolDict8598(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\nwarrow").setAttributes(colorCmd);}
function symbolDict8599(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\nearrow").setAttributes(colorCmd);}
function symbolDict8600(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\searrow").setAttributes(colorCmd);}
function symbolDict8601(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\swarrow").setAttributes(colorCmd);}
function symbolDict8656(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Leftarrow").setAttributes(colorCmd);}
function symbolDict8657(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Uparrow").setAttributes(colorCmd);}
function symbolDict8658(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Rightarrow").setAttributes(colorCmd);}
function symbolDict8659(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Downarrow").setAttributes(colorCmd);}
function symbolDict8660(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Leftrightarrow").setAttributes(colorCmd);}
function symbolDict8661(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\Updownarrow").setAttributes(colorCmd);}
function symbolDict8652(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\rightleftharpoons").setAttributes(colorCmd);}
function symbolDict8734(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\infty").setAttributes(colorCmd);}
function symbolDict8704(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\forall").setAttributes(colorCmd);}
function symbolDict8706(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\partial").setAttributes(colorCmd);}
function symbolDict8707(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\exists").setAttributes(colorCmd);}
function symbolDict8708(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\nexists").setAttributes(colorCmd);}
function symbolDict8709(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\varnothing").setAttributes(colorCmd);}
function symbolDict8710(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\triangle").setAttributes(colorCmd);}
function symbolDict8711(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\nabla").setAttributes(colorCmd);}
function symbolDict8712(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\in").setAttributes(colorCmd);}
function symbolDict8713(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\notin").setAttributes(colorCmd);}
function symbolDict8719(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\prod").setAttributes(colorCmd);}
function symbolDict8721(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\sum").setAttributes(colorCmd);}
function symbolDict8730(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\sqrt{}").setAttributes(colorCmd);}
function symbolDict8747(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\int").setAttributes(colorCmd);}
function symbolDict8748(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\iint").setAttributes(colorCmd);}
function symbolDict8749(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\iiint").setAttributes(colorCmd);}
function symbolDict8750(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\oint").setAttributes(colorCmd);}
function symbolDict8751(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\oiint").setAttributes(colorCmd);}
function symbolDict8752(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\oiiint").setAttributes(colorCmd);}
function symbolDict8764(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\tilde").setAttributes(colorCmd);}
function symbolDictlim(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\lim").setAttributes(colorCmd);}
function symbolDict8723(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\pm").setAttributes(colorCmd);}
function symbolDict8743(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\wedge").setAttributes(colorCmd);}
function symbolDict8744(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\vee").setAttributes(colorCmd);}
function symbolDict8745(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\cap").setAttributes(colorCmd);}
function symbolDict8746(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\cup").setAttributes(colorCmd);}
function symbolDict247(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\div").setAttributes(colorCmd);}
function symbolDict215(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\times").setAttributes(colorCmd);}
function symbolDict8773(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\cong").setAttributes(colorCmd);}
function symbolDict8801(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\equiv").setAttributes(colorCmd);}
function symbolDict8804(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\leq").setAttributes(colorCmd);}
function symbolDict8805(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\geq").setAttributes(colorCmd);}
function symbolDict8834(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\subset").setAttributes(colorCmd);}
function symbolDict8835(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\supset").setAttributes(colorCmd);}
function symbolDict8838(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\subseteq").setAttributes(colorCmd);}
function symbolDict8839(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\supseteq").setAttributes(colorCmd);}
function symbolDict8853(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\oplus").setAttributes(colorCmd);}
function symbolDict8855(){var colorCmd = {}; colorCmd[DocumentApp.Attribute.FOREGROUND_COLOR] = '#003262'; DocumentApp.getActiveDocument().getCursor().insertText("\\otimes").setAttributes(colorCmd);}

function envArray(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{array}{}\n\n\\end{array}");}
function envCenter(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{center}\n\n\\end{center}");}
function envDesc(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{description}\n\\item\n\\end{description}");}
function envEnum(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{enumerate}\n\item\n\\end{enumerate}");}
function envEqnArray(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{eqnarray}\n\n\\end{eqnarray}");}
function envEqn(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{equation}\n\n\\end{equation}");}
function envEqns(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{equation*}\n\n\\end{equation*}");}
function envFig(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{figure}[]\n\n\\end{figure}");}
function envFlushL(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{flushleft}\n\n\\end{flushleft}");}
function envFlushR(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{flushright}\n\n\\end{flushright}");}
function envItem(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{itemize}\n\n\\end{itemize}");}
function envList(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{list}{}{}\n\n\\end{list}");}
function envMiniPage(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{minipage}[]{}\n\n\\end{minipage}");}
function envPic(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{picture}(,)(,)\n\n\\end{picture}");}
function envQuotation(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{quotation}\n\n\\end{quotation}");}
function envQuote(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{quote}\n\n\\end{quote}");}
function envTabbing(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{tabbing}\n\n\\end{tabbing}");}
function envTable(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{table}[]\n\n\\end{table}");}
function envTabular(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{tabular}[]{}\n\n\\end{tabular}");}
function envTabulars(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{tabular*}{}[]{}\n\n\\end{tabular*}");}
function envBib(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{thebibliography}{}\n\\bibitem[]{}\n\\end{thebibliography}");}
function envTheorem(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{theorem}\n\n\\end{theorem}");}
function envTitlePage(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{titlepage}\n\n\\end{titlepage}");}
function envVerbatim(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{verbatim}\n\n\\end{verbatim}");}
function envVerse(){DocumentApp.getActiveDocument().getCursor().insertText("\\begin{verse}\n\n\\end{verse}");}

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
  greeksUpper.addItem(String.fromCharCode(931), "symbolDict932");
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
  ui.createAddonMenu().addItem('Start GLaTeX', 'startGLaTeX').addItem('Open preview', 'openPreview').addItem('Color Syntax', 'colorSyntax').addSubMenu(symDict).addSubMenu(envs).addToUi();
}

function onInstall(e) {
  onOpen(e);
}
