// ---------- Code-editor look and LaTeX syntax highlighting ----------
//
// Google Docs gives scripts no "on edit" event, so the preview tab (preview.html) calls
// highlight() every few seconds while it is open. The first call colours every tab; later
// calls only recolour paragraphs (= source lines) whose text changed. A change that affects
// the lines after it (opening $$, \begin{equation}, \begin{lstlisting}, ...) recolours
// following lines until the colouring no longer differs.

var THEMES = {
  light: {
    background: '#ffffff', text: '#1f1f1f', command: '#0000ff', brace: '#af00db',
    env: '#267f99', math: '#098658', comment: '#008000', verbatim: '#a31515',
    field: '#001080', value: '#a31515'
  },
  dark: {
    background: '#1e1e1e', text: '#d4d4d4', command: '#569cd6', brace: '#ffd700',
    env: '#4ec9b0', math: '#b5cea8', comment: '#6a9955', verbatim: '#ce9178',
    field: '#9cdcfe', value: '#ce9178'
  }
};
var EDITOR_FONT = 'Roboto Mono';
var EDITOR_FONT_SIZE = 10;
var HIGHLIGHT_VERSION = '2';   // change to recolour everything after editing the rules below

// ----- Menu items -----

function lightTheme() { applyThemeFromMenu('light'); }
function darkTheme() { applyThemeFromMenu('dark'); }

function applyThemeFromMenu(name) {
  var docId = DocumentApp.getActiveDocument().getId();
  setTheme(docId, name);
  highlightDoc(docId, 240000);   // a menu call may run 6 minutes; the preview tab finishes the rest
}

// Also called from the preview tab's theme button.
function setTheme(docId, name) {
  var theme = THEMES[name] ? name : 'light';
  var doc = DocumentApp.openById(docId);
  var pt = function (n) { return { magnitude: n, unit: 'PT' }; };
  var bg = hexToRgb(THEMES[theme].background);
  var requests = allTabs(doc).map(function (tab) {
    return { updateDocumentStyle: {
      tabId: tab.id,
      documentStyle: {
        background: { color: { color: { rgbColor: bg } } },
        marginTop: pt(24), marginBottom: pt(24), marginLeft: pt(24), marginRight: pt(24)
      },
      fields: 'background,marginTop,marginBottom,marginLeft,marginRight'
    } };
  });
  Docs.Documents.batchUpdate({ requests: requests }, docId);
  try {
    // Pageless: one long page, like an editor. Skipped if this Docs API version lacks it.
    Docs.Documents.batchUpdate({ requests: allTabs(doc).map(function (tab) {
      return { updateDocumentStyle: { tabId: tab.id,
        documentStyle: { documentFormat: { documentMode: 'PAGELESS' } }, fields: 'documentFormat' } };
    }) }, docId);
  } catch (e) { /* keep pages */ }
  CacheService.getScriptCache().put('glatex-theme:' + docId, theme, 21600);
  return theme;
}

// 'light' or 'dark', from the page colour of the Doc's first tab.
function getTheme(docId) {
  var cache = CacheService.getScriptCache();
  var cached = cache.get('glatex-theme:' + docId);
  if (cached) return cached;
  var theme = 'light';
  try {
    var d = Docs.Documents.get(docId, { includeTabsContent: true,
      fields: 'tabs(documentTab(documentStyle(background)))' });
    var c = d.tabs[0].documentTab.documentStyle.background.color.color.rgbColor;
    var lum = 0.2126 * (c.red || 0) + 0.7152 * (c.green || 0) + 0.0722 * (c.blue || 0);
    if (lum < 0.5) theme = 'dark';
  } catch (e) { /* no page colour set: light */ }
  cache.put('glatex-theme:' + docId, theme, 21600);
  return theme;
}

function hexToRgb(hex) {
  var n = parseInt(hex.slice(1), 16);
  return { red: (n >> 16 & 255) / 255, green: (n >> 8 & 255) / 255, blue: (n & 255) / 255 };
}

// ----- Highlighting -----

// Called by the preview tab. Returns { theme, painted, more } (more: ran out of time, call again).
function highlight(docId) {
  return highlightDoc(docId, 20000);
}

function highlightDoc(docId, budgetMs) {
  var lock = LockService.getUserLock();
  if (!lock.tryLock(0)) return { busy: true, more: false };   // another call is still running
  try {
    var t0 = Date.now();
    var doc = DocumentApp.openById(docId);
    var themeName = getTheme(docId), theme = THEMES[themeName];
    var cache = CacheService.getUserCache();
    var painted = 0, more = false;
    var tabs = allTabs(doc);
    for (var k = 0; k < tabs.length && !more; k++) {
      var tab = tabs[k];
      var key = 'glatex-hl:' + docId + ':' + tab.id;
      var body = tab.body;
      var whole = hashText(HIGHLIGHT_VERSION + themeName + body.getText());
      var saved = null;
      try { saved = JSON.parse(cache.get(key) || 'null'); } catch (e) { saved = null; }
      if (saved && saved.whole === whole) continue;           // tab unchanged since last time

      // Colour of every line, from the line's text and the state the previous lines leave
      // (inside verbatim / display math). A line is painted when its (state, text) is new,
      // or occurs more often than before (a copy of an existing line was typed or pasted).
      var paras = body.getParagraphs();
      // A tab named like "refs.bib" is a BibTeX file, every other tab is LaTeX.
      var tokenize = /\.bib$/i.test(tab.title) ? tokenizeBibLine : tokenizeLine;
      var lines = [], count = {}, state = tokenize === tokenizeBibLine ? { bib: 'out', depth: 0 } : { verb: null, math: null };
      for (var i = 0; i < paras.length; i++) {
        var text = paras[i].getText();
        var h = hashText(themeName + '|' + JSON.stringify(state) + '|' + text);
        var tok = tokenize(text, state);
        lines.push({ para: paras[i], text: text, hash: h, ranges: tok.ranges });
        count[h] = (count[h] || 0) + 1;
        state = tok.state;
      }
      var before = saved ? saved.count : null;
      var done = {};
      for (var j = 0; j < lines.length; j++) {
        var line = lines[j];
        if (before && (before[line.hash] || 0) >= count[line.hash]) continue;   // unchanged
        if (before && !line.text) continue;   // a new empty line already has its neighbour's style
        paintLine(line.para, line.text, line.ranges, theme);
        painted++;
        done[line.hash] = true;
        if (Date.now() - t0 > budgetMs) { more = true; break; }
      }
      // Remember what is coloured now. If time ran out, keep the old counts for lines not
      // reached yet, so they are painted on the next call.
      var now = {};
      for (var h2 in count) {
        now[h2] = !more || done[h2] || (before && (before[h2] || 0) >= count[h2]) ? count[h2] : 0;
      }
      try {
        cache.put(key, JSON.stringify({ whole: more ? null : whole, count: now }), 21600);
      } catch (e) { /* too large for the cache: the next call checks every line again */ }
    }
    return { theme: themeName, painted: painted, more: more };
  } finally {
    lock.releaseLock();
  }
}

// Forget what was coloured, so the next highlight() repaints everything.
function resetHighlight(docId) {
  var doc = DocumentApp.openById(docId);
  CacheService.getUserCache().removeAll(allTabs(doc).map(function (tab) {
    return 'glatex-hl:' + docId + ':' + tab.id;
  }));
}

function paintLine(para, text, ranges, theme) {
  var style = {};
  style[DocumentApp.Attribute.FONT_FAMILY] = EDITOR_FONT;
  style[DocumentApp.Attribute.FONT_SIZE] = EDITOR_FONT_SIZE;
  style[DocumentApp.Attribute.FOREGROUND_COLOR] = theme.text;
  style[DocumentApp.Attribute.BOLD] = false;
  style[DocumentApp.Attribute.ITALIC] = false;
  style[DocumentApp.Attribute.UNDERLINE] = false;
  style[DocumentApp.Attribute.LINE_SPACING] = 1;
  style[DocumentApp.Attribute.SPACING_BEFORE] = 0;
  style[DocumentApp.Attribute.SPACING_AFTER] = 0;
  para.setAttributes(style);
  if (!text.length) return;
  var t = para.editAsText();
  t.setBackgroundColor(0, text.length - 1, null);   // pasted text may bring a highlight colour
  for (var r = 0; r < ranges.length; r++) {
    t.setForegroundColor(ranges[r][0], ranges[r][1] - 1, theme[ranges[r][2]]);
  }
}

// All document tabs (nested ones too) with their Docs API id.
function allTabs(doc) {
  var out = [];
  var walk = function (tabs) {
    tabs.forEach(function (tab) {
      if (tab.getType() === DocumentApp.TabType.DOCUMENT_TAB) {
        out.push({ id: tab.getId(), title: tab.getTitle().trim(), body: tab.asDocumentTab().getBody() });
      }
      walk(tab.getChildTabs());
    });
  };
  walk(doc.getTabs());
  return out;
}

function hashText(s) {   // FNV-1a, 32 bit
  var h = 0x811c9dc5;
  for (var i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h.toString(36) + s.length.toString(36);
}

// ----- LaTeX tokenizer (one line) -----
//
// state: { verb: name of an open verbatim-like environment, math: what ends the open math
// ('$', '$$', '\\)', '\\]' or 'env:align*') }. Returns { ranges: [[start, end, role]], state }
// with role one of command, brace, env, math, comment, verbatim (text not listed: plain).

var VERBATIM_ENVS = /^(verbatim\*?|Verbatim|lstlisting|minted|comment|filecontents\*?)$/;
var MATH_ENVS = /^(equation|align|alignat|gather|multline|flalign|eqnarray|displaymath|math|dmath)\*?$/;

function tokenizeLine(text, state) {
  var ranges = [];
  var s = { verb: state.verb, math: state.math };
  var n = text.length, i = 0;
  var add = function (a, b, role) {
    if (b <= a) return;
    var last = ranges[ranges.length - 1];
    if (last && last[1] === a && last[2] === role) last[1] = b;
    else ranges.push([a, b, role]);
  };
  if (!text.trim() && (s.math === '$' || s.math === '\\)')) s.math = null;   // TeX ends inline math at a blank line

  if (s.verb) {
    var close = text.indexOf('\\end{' + s.verb + '}');
    if (close < 0) { add(0, n, 'verbatim'); return { ranges: ranges, state: s }; }
    add(0, close, 'verbatim');
    i = close;
    s.verb = null;
  }
  while (i < n) {
    var c = text.charAt(i);
    var plain = s.math ? 'math' : null;
    if (c === '%') {
      var eol = text.indexOf('\u000b', i);   // Shift+Enter line break inside the paragraph
      if (eol < 0) eol = n;
      add(i, eol, 'comment');
      i = eol;
      continue;
    }
    if (c === '\\') {
      var m = /^\\([A-Za-z]+\*?|[^A-Za-z])?/.exec(text.slice(i, i + 64));
      var name = m[1] || '';
      var len = 1 + name.length;
      if (name === '(' || name === '[') {
        add(i, i + len, 'command');
        if (!s.math) s.math = name === '(' ? '\\)' : '\\]';
        i += len; continue;
      }
      if (name === ')' || name === ']') {
        add(i, i + len, 'command');
        if (s.math === '\\' + name) s.math = null;
        i += len; continue;
      }
      if (name === 'begin' || name === 'end') {
        add(i, i + len, 'command');
        i += len;
        var env = /^(\s*)\{([^}]*)\}/.exec(text.slice(i));
        if (!env) continue;
        var open = i + env[1].length;
        add(open, open + 1, 'brace');
        add(open + 1, open + 1 + env[2].length, 'env');
        add(open + 1 + env[2].length, open + 2 + env[2].length, 'brace');
        i = open + 2 + env[2].length;
        var envName = env[2].trim();
        if (name === 'begin' && VERBATIM_ENVS.test(envName)) {
          // Options on the same line ([language=Clean]) stay highlighted, the rest is verbatim.
          i += /^\s*(\[[^\]]*\]|\{[^}]*\})*/.exec(text.slice(i))[0].length;
          var endHere = text.indexOf('\\end{' + envName + '}', i);
          if (endHere < 0) { add(i, n, 'verbatim'); s.verb = envName; i = n; }
          else { add(i, endHere, 'verbatim'); i = endHere; }
        } else if (name === 'begin' && MATH_ENVS.test(envName) && !s.math) {
          s.math = 'env:' + envName;
        } else if (name === 'end' && s.math === 'env:' + envName) {
          s.math = null;
        }
        continue;
      }
      if ((name === 'verb' || name === 'verb*' || name === 'lstinline') && i + len < n &&
          text.charAt(i + len) !== '{' && text.charAt(i + len) !== '[') {
        var delim = text.charAt(i + len);
        var stop = text.indexOf(delim, i + len + 1);
        if (stop < 0) stop = n - 1;
        add(i, i + len, 'command');
        add(i + len, stop + 1, 'verbatim');
        i = stop + 1; continue;
      }
      add(i, i + Math.max(len, 1), 'command');
      i += Math.max(len, 1);
      continue;
    }
    if (c === '$') {
      var dbl = text.charAt(i + 1) === '$';
      if (dbl && (!s.math || s.math === '$$')) {
        add(i, i + 2, 'math');
        s.math = s.math ? null : '$$';
        i += 2; continue;
      }
      if (!s.math || s.math === '$') {
        add(i, i + 1, 'math');
        s.math = s.math ? null : '$';
        i++; continue;
      }
    }
    if (c === '{' || c === '}') { add(i, i + 1, 'brace'); i++; continue; }
    if (plain) add(i, i + 1, plain);
    i++;
  }
  return { ranges: ranges, state: s };
}

// ----- BibTeX tokenizer (one line) -----
//
// state.bib: 'out'   between entries (BibTeX ignores that text: shown as a comment)
//            'type'  after @, reading the entry type
//            'key'   after "@type{", reading the citation key
//            'field' inside the entry, between fields
//            'brace' / 'quote' inside a {...} / "..." value (state.depth = open braces)
// Roles: command (@type, \commands in values), env (citation key), field (field names),
// value, brace, comment.

function tokenizeBibLine(text, state) {
  var ranges = [];
  var s = { bib: state.bib, depth: state.depth, entry: state.entry };
  var n = text.length, i = 0;
  var add = function (a, b, role) {
    if (b <= a) return;
    var last = ranges[ranges.length - 1];
    if (last && last[1] === a && last[2] === role) last[1] = b;
    else ranges.push([a, b, role]);
  };
  while (i < n) {
    var c = text.charAt(i);
    if (s.bib === 'out') {
      if (c === '@') {
        var type = /^@\s*([A-Za-z]*)/.exec(text.slice(i));
        add(i, i + type[0].length, 'command');
        i += type[0].length;
        s.bib = 'type';
        s.entry = type[1].toLowerCase();
        continue;
      }
      var at = text.indexOf('@', i);
      if (at < 0) at = n;
      add(i, at, 'comment');
      i = at;
      continue;
    }
    if (s.bib === 'type') {
      if (c === '{' || c === '(') {
        add(i, i + 1, 'brace');
        i++;
        s.depth = 0;
        // @string{name = ...} and @preamble{...} have no key; @comment{...} is ignored.
        s.bib = s.entry === 'comment' ? 'brace' : s.entry === 'string' || s.entry === 'preamble' ? 'field' : 'key';
        if (s.entry === 'comment') s.depth = 1;
        continue;
      }
      if (!/\s/.test(c)) { s.bib = 'out'; continue; }   // not an entry after all
      i++;
      continue;
    }
    if (s.bib === 'key') {
      var key = /^[^,\s}]*/.exec(text.slice(i))[0];
      add(i, i + key.length, 'env');
      i += key.length;
      if (i < n && text.charAt(i) === ',') { i++; s.bib = 'field'; }
      else if (i < n && text.charAt(i) === '}') { add(i, i + 1, 'brace'); i++; s.bib = 'out'; }
      else if (key.length === 0) i++;
      continue;
    }
    if (s.bib === 'field') {
      if (c === '}' || c === ')') { add(i, i + 1, 'brace'); i++; s.bib = 'out'; continue; }
      if (c === '{') { add(i, i + 1, 'brace'); i++; s.bib = 'brace'; s.depth = 1; continue; }
      if (c === '"') { add(i, i + 1, 'value'); i++; s.bib = 'quote'; s.depth = 0; continue; }
      if (c === '%') { add(i, n, 'comment'); i = n; continue; }
      var word = /^[A-Za-z0-9_:.+\-]+/.exec(text.slice(i));
      if (word) {
        // A name before "=" is a field; after "=" it is a number or an @string abbreviation.
        var isField = /^\s*=/.test(text.slice(i + word[0].length));
        add(i, i + word[0].length, isField ? 'field' : /^\d+$/.test(word[0]) ? 'value' : 'env');
        i += word[0].length;
        continue;
      }
      i++;
      continue;
    }
    // Inside a value.
    if (c === '\\') {
      var cmd = /^\\([A-Za-z]+|.)?/.exec(text.slice(i, i + 64))[0];
      add(i, i + cmd.length, 'command');
      i += cmd.length;
      continue;
    }
    if (c === '{') { s.depth++; add(i, i + 1, s.bib === 'brace' && s.depth === 1 ? 'brace' : 'value'); i++; continue; }
    if (c === '}') {
      s.depth--;
      if (s.bib === 'brace' && s.depth === 0) {
        add(i, i + 1, 'brace');
        s.bib = s.entry === 'comment' ? 'out' : 'field';
      } else add(i, i + 1, 'value');
      i++;
      continue;
    }
    if (c === '"' && s.bib === 'quote' && s.depth === 0) { add(i, i + 1, 'value'); i++; s.bib = 'field'; continue; }
    add(i, i + 1, s.entry === 'comment' ? 'comment' : 'value');
    i++;
  }
  return { ranges: ranges, state: s };
}
