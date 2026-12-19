const ROW_HEIGHT_PX = 22;
const OVERSCAN_ROWS = 4;
const GUTTER_WIDTH_PX = 64;
const CODE_LEFT_PADDING_PX = 12;
const CHAR_WIDTH_FALLBACK_PX = 8.4;
const IME_PROCESSING_KEYCODE = 229;
const KEYWORDS = new Set([
  "const",
  "let",
  "function",
  "return",
  "export",
  "import",
  "interface",
  "if",
  "else",
  "for",
  "class",
]);

const SMALL_SAMPLE = [
  "export function greet(name: string) {",
  '  const message = "hello " + name;',
  "  return message.length + 42;",
  "}",
  "",
  "Type Nordic AltGr chars here: { [ ] } \\ @ ~ $ |",
  "Try dead keys, emoji, drag-select + copy/paste, or Remote Edit in 3s.",
].join("\n");

function buildLargeDocument(lineCount) {
  const lines = new Array(lineCount);
  for (let index = 0; index < lineCount; index++) {
    lines[index] =
      index % 4 === 0
        ? `export function compute_${index}(value: number) { return value + ${index}; }`
        : `  const label_${index} = "row-${index}-token";`;
  }
  return lines.join("\n");
}

function tokenizeLine(text) {
  const tokens = [];
  const pattern = /"(?:[^"\\]|\\.)*"|\b\d+\b|\b[A-Za-z_][A-Za-z0-9_]*\b/g;
  let lastIndex = 0;
  let match = pattern.exec(text);
  while (match !== null) {
    if (match.index > lastIndex) {
      tokens.push({ cls: "", text: text.slice(lastIndex, match.index) });
    }
    const word = match[0];
    let cls = "";
    if (word.startsWith('"')) cls = "tok-str";
    else if (word.charCodeAt(0) >= 48 && word.charCodeAt(0) <= 57) cls = "tok-num";
    else if (KEYWORDS.has(word)) cls = "tok-kw";
    else if (text.charCodeAt(match.index + word.length) === 40) cls = "tok-fn";
    tokens.push({ cls, text: word });
    lastIndex = match.index + word.length;
    match = pattern.exec(text);
  }
  if (lastIndex < text.length) {
    tokens.push({ cls: "", text: text.slice(lastIndex) });
  }
  return tokens;
}

const editorPane = document.getElementById("editorPane");
const editorSpacer = document.getElementById("editorSpacer");
const linePool = document.getElementById("linePool");
const caretEl = document.getElementById("caretEl");
const hiddenSink = document.getElementById("hiddenSink");
const eventLog = document.getElementById("eventLog");

const metricMode = document.getElementById("metricMode");
const metricCaret = document.getElementById("metricCaret");
const metricLines = document.getElementById("metricLines");
const metricPool = document.getElementById("metricPool");
const metricFrame = document.getElementById("metricFrame");
const metricType = document.getElementById("metricType");
const metricAltGr = document.getElementById("metricAltGr");
const metricShortcuts = document.getElementById("metricShortcuts");
const metricSqlite = document.getElementById("metricSqlite");
const metricHighlights = document.getElementById("metricHighlights");
const runtimeChip = document.getElementById("runtimeChip");

const modeEditContextBtn = document.getElementById("modeEditContext");
const modeTextareaBtn = document.getElementById("modeTextarea");

const state = {
  mode: "EditContext" in window ? "editcontext" : "textarea",
  text: SMALL_SAMPLE,
  lines: SMALL_SAMPLE.split("\n"),
  lineStarts: [],
  selectionStart: 0,
  selectionEnd: 0,
  composing: false,
  compositionStart: 0,
  compositionEnd: 0,
  textFormats: [],
  altGrShortcutLeaks: 0,
  shortcutsTriggered: 0,
  remoteEditCount: 0,
  queuedRemotePrefixes: [],
  searchTerm: "message",
  agentOffset: 42,
  dragging: false,
  events: [],
};

let editContext = null;
const pooledRows = [];
const lineIndexToPoolSlot = new Map();

function computeRequiredPoolSize() {
  const paneHeight = editorPane.clientHeight || 760;
  return Math.max(40, Math.ceil(paneHeight / ROW_HEIGHT_PX) + OVERSCAN_ROWS * 2 + 4);
}

function ensurePoolSize() {
  const needed = computeRequiredPoolSize();
  while (pooledRows.length < needed) {
    const row = document.createElement("div");
    row.className = "editor-row";
    const gutter = document.createElement("span");
    gutter.className = "gutter";
    const codeCell = document.createElement("span");
    codeCell.className = "code-cell";
    row.append(gutter, codeCell);
    linePool.append(row);
    pooledRows.push({ row, gutter, codeCell, lineIndex: -1, renderedText: null });
  }
  metricPool.textContent = String(pooledRows.length);
}

function recomputeLineStarts() {
  state.lines = state.text.split("\n");
  state.lineStarts = new Array(state.lines.length);
  let offset = 0;
  for (let index = 0; index < state.lines.length; index++) {
    state.lineStarts[index] = offset;
    offset += state.lines[index].length + 1;
  }
  editorSpacer.style.height = `${Math.max(state.lines.length * ROW_HEIGHT_PX + 120, 400)}px`;
  metricLines.textContent = String(state.lines.length);
}

function applyIncrementalEditToLines(from, to, insertText) {
  const startInfo = offsetToLineCol(from);
  const endInfo = offsetToLineCol(to);
  const before = state.lines[startInfo.line].slice(0, startInfo.col);
  const after = state.lines[endInfo.line].slice(endInfo.col);
  const replacementLines = (before + insertText + after).split("\n");
  const removedCount = endInfo.line - startInfo.line + 1;
  state.lines.splice(startInfo.line, removedCount, ...replacementLines);
  state.text = state.text.slice(0, from) + insertText + state.text.slice(to);

  if (replacementLines.length === removedCount) {
    const lengthDelta = insertText.length - (to - from);
    if (lengthDelta !== 0) {
      for (let index = startInfo.line + 1; index < state.lineStarts.length; index++) {
        state.lineStarts[index] += lengthDelta;
      }
    }
  } else {
    state.lineStarts = new Array(state.lines.length);
    let offset = 0;
    for (let index = 0; index < state.lines.length; index++) {
      state.lineStarts[index] = offset;
      offset += state.lines[index].length + 1;
    }
    editorSpacer.style.height = `${Math.max(state.lines.length * ROW_HEIGHT_PX + 120, 400)}px`;
  }
  metricLines.textContent = String(state.lines.length);
}

function offsetToLineCol(offset) {
  const clamped = Math.max(0, Math.min(offset, state.text.length));
  let low = 0;
  let high = state.lineStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (state.lineStarts[mid] <= clamped) low = mid;
    else high = mid - 1;
  }
  return { line: low, col: clamped - state.lineStarts[low] };
}

function logEvent(message) {
  state.events.push(message);
  if (state.events.length > 100) state.events.shift();
  eventLog.textContent = state.events.slice(-26).join("\n");
  eventLog.scrollTop = eventLog.scrollHeight;
}

function buildRangeInCell(codeCell, startCol, endCol) {
  if (endCol <= startCol) return null;
  let offset = 0;
  let startNode = null;
  let startOff = 0;
  let endNode = null;
  let endOff = 0;

  const walker = document.createTreeWalker(codeCell, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const len = node.nodeValue.length;
    if (!startNode && offset + len >= startCol) {
      startNode = node;
      startOff = Math.max(0, startCol - offset);
    }
    if (offset + len >= endCol) {
      endNode = node;
      endOff = Math.max(0, endCol - offset);
      break;
    }
    offset += len;
    node = walker.nextNode();
  }
  if (!startNode || !endNode) return null;
  const range = new Range();
  range.setStart(startNode, startOff);
  range.setEnd(endNode, endOff);
  return range;
}

function measureCaretRect(offset) {
  const paneRect = editorPane.getBoundingClientRect();
  const { line, col } = offsetToLineCol(offset);
  const slot = lineIndexToPoolSlot.get(line);
  if (slot !== undefined) {
    const entry = pooledRows[slot];
    const lineText = state.lines[line];
    if (col > 0 && lineText.length > 0) {
      const range = buildRangeInCell(
        entry.codeCell,
        Math.max(0, col - 1),
        Math.min(col, lineText.length),
      );
      if (range) {
        const rects = range.getClientRects();
        const rect = rects[rects.length - 1];
        if (rect && rect.height > 0) {
          return new DOMRect(rect.right, rect.top, 2, ROW_HEIGHT_PX);
        }
      }
    }
    const cellRect = entry.codeCell.getBoundingClientRect();
    return new DOMRect(
      cellRect.left + CODE_LEFT_PADDING_PX + col * CHAR_WIDTH_FALLBACK_PX,
      cellRect.top,
      2,
      ROW_HEIGHT_PX,
    );
  }
  return new DOMRect(
    paneRect.left + GUTTER_WIDTH_PX + CODE_LEFT_PADDING_PX + col * CHAR_WIDTH_FALLBACK_PX,
    paneRect.top + line * ROW_HEIGHT_PX - editorPane.scrollTop,
    2,
    ROW_HEIGHT_PX,
  );
}

function measureCharBoundsForRange(rangeStart, rangeEnd) {
  const bounds = [];
  for (let offset = rangeStart; offset < rangeEnd; offset++) {
    const { line, col } = offsetToLineCol(offset);
    const slot = lineIndexToPoolSlot.get(line);
    let charRect = null;
    if (slot !== undefined) {
      const entry = pooledRows[slot];
      const lineText = state.lines[line];
      if (col < lineText.length) {
        const range = buildRangeInCell(entry.codeCell, col, col + 1);
        if (range) {
          const rect = range.getClientRects()[0];
          if (rect && rect.width > 0) {
            charRect = new DOMRect(rect.left, rect.top, rect.width, ROW_HEIGHT_PX);
          }
        }
      }
    }
    if (!charRect) {
      const caretRect = measureCaretRect(offset);
      charRect = new DOMRect(caretRect.x, caretRect.y, CHAR_WIDTH_FALLBACK_PX, ROW_HEIGHT_PX);
    }
    bounds.push(charRect);
  }
  return bounds;
}

function syncEditContextBounds() {
  if (!editContext) return;
  const paneRect = editorPane.getBoundingClientRect();
  const caretRect = measureCaretRect(state.selectionEnd);
  editContext.updateControlBounds(paneRect);
  editContext.updateSelectionBounds(caretRect);
}

function syncEditContextFull() {
  if (!editContext) return;
  editContext.updateText(0, editContext.text.length, state.text);
  editContext.updateSelection(state.selectionStart, state.selectionEnd);
  syncEditContextBounds();
}

function positionTextareaAtCaret() {
  const { line, col } = offsetToLineCol(state.selectionEnd);
  const caretRect = measureCaretRect(state.selectionEnd);
  const paneRect = editorPane.getBoundingClientRect();
  const x = Math.max(GUTTER_WIDTH_PX + CODE_LEFT_PADDING_PX, caretRect.left - paneRect.left);
  const y = line * ROW_HEIGHT_PX;
  hiddenSink.style.transform = `translate(${x}px, ${y}px)`;
  hiddenSink.dataset.caretCol = String(col);
}

function syncTextareaFull() {
  if (hiddenSink.value !== state.text) {
    hiddenSink.value = state.text;
  }
  hiddenSink.setSelectionRange(state.selectionStart, state.selectionEnd);
  positionTextareaAtCaret();
}

function loadDocument(nextText) {
  state.text = nextText;
  state.selectionStart = 0;
  state.selectionEnd = 0;
  state.composing = false;
  state.textFormats = [];
  editorPane.scrollTop = 0;
  recomputeLineStarts();
  renderViewport();
  if (state.mode === "editcontext") syncEditContextFull();
  else syncTextareaFull();
}

function applyLocalEdit(from, to, insertText, newCaret) {
  applyIncrementalEditToLines(from, to, insertText);
  state.selectionStart = newCaret;
  state.selectionEnd = newCaret;
  renderViewport();
  if (state.mode === "editcontext" && editContext) {
    editContext.updateText(from, to, insertText);
    editContext.updateSelection(state.selectionStart, state.selectionEnd);
    syncEditContextBounds();
  } else {
    syncTextareaFull();
  }
}

function applyRemotePrefixNow(prefix) {
  const delta = prefix.length;
  applyIncrementalEditToLines(0, 0, prefix);
  state.selectionStart += delta;
  state.selectionEnd += delta;
  renderViewport();
  if (state.mode === "editcontext" && editContext) {
    editContext.updateText(0, 0, prefix);
    editContext.updateSelection(state.selectionStart, state.selectionEnd);
    syncEditContextBounds();
  } else {
    syncTextareaFull();
  }
  logEvent(`remote-edit applied +${delta} (mode=${state.mode} caret=${state.selectionEnd})`);
}

function flushQueuedRemoteEdits() {
  if (state.queuedRemotePrefixes.length === 0) return;
  const queued = state.queuedRemotePrefixes.splice(0);
  for (const prefix of queued) {
    applyRemotePrefixNow(prefix);
  }
}

function injectRemoteEditAboveCaret() {
  const prefix = `const remote_${++state.remoteEditCount} = ${state.remoteEditCount};\n`;
  if (state.composing) {
    state.queuedRemotePrefixes.push(prefix);
    logEvent(
      `remote-edit queued during active IME composition (queued=${state.queuedRemotePrefixes.length})`,
    );
    return;
  }
  applyRemotePrefixNow(prefix);
}

function updateCssHighlights(firstVisible, lastVisible) {
  if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight === "undefined") {
    metricHighlights.textContent = "unsupported";
    return;
  }

  const selectionRanges = [];
  const searchRanges = [];
  const agentRanges = [];
  const imeRanges = [];
  const imeThickRanges = [];

  const selFrom = Math.min(state.selectionStart, state.selectionEnd);
  const selTo = Math.max(state.selectionStart, state.selectionEnd);

  for (const entry of pooledRows) {
    if (entry.lineIndex < firstVisible || entry.lineIndex >= lastVisible) continue;
    const lineStart = state.lineStarts[entry.lineIndex];
    const lineText = state.lines[entry.lineIndex];
    const lineEnd = lineStart + lineText.length;

    if (selTo > selFrom && selFrom < lineEnd && selTo > lineStart) {
      const range = buildRangeInCell(
        entry.codeCell,
        Math.max(0, selFrom - lineStart),
        Math.min(lineText.length, selTo - lineStart),
      );
      if (range) selectionRanges.push(range);
    }

    if (state.composing && state.textFormats.length > 0) {
      for (const fmt of state.textFormats) {
        if (fmt.rangeStart < lineEnd && fmt.rangeEnd > lineStart) {
          const range = buildRangeInCell(
            entry.codeCell,
            Math.max(0, fmt.rangeStart - lineStart),
            Math.min(lineText.length, fmt.rangeEnd - lineStart),
          );
          if (range) {
            if (fmt.underlineThickness === "thick") imeThickRanges.push(range);
            else imeRanges.push(range);
          }
        }
      }
    } else if (state.composing && state.compositionEnd > state.compositionStart) {
      if (state.compositionStart < lineEnd && state.compositionEnd > lineStart) {
        const range = buildRangeInCell(
          entry.codeCell,
          Math.max(0, state.compositionStart - lineStart),
          Math.min(lineText.length, state.compositionEnd - lineStart),
        );
        if (range) imeRanges.push(range);
      }
    }

    if (state.searchTerm) {
      let searchIdx = lineText.indexOf(state.searchTerm);
      while (searchIdx !== -1) {
        const range = buildRangeInCell(
          entry.codeCell,
          searchIdx,
          searchIdx + state.searchTerm.length,
        );
        if (range) searchRanges.push(range);
        searchIdx = lineText.indexOf(state.searchTerm, searchIdx + state.searchTerm.length);
      }
    }

    if (state.agentOffset >= lineStart && state.agentOffset < lineEnd) {
      const col = state.agentOffset - lineStart;
      const range = buildRangeInCell(entry.codeCell, col, Math.min(lineText.length, col + 1));
      if (range) agentRanges.push(range);
    }
  }

  CSS.highlights.set("editor-selection", new Highlight(...selectionRanges));
  CSS.highlights.set("editor-search", new Highlight(...searchRanges));
  CSS.highlights.set("agent-cursor", new Highlight(...agentRanges));
  CSS.highlights.set("ime-composition", new Highlight(...imeRanges));
  CSS.highlights.set("ime-composition-thick", new Highlight(...imeThickRanges));
  metricHighlights.textContent = `active (sel=${selectionRanges.length} search=${searchRanges.length} agent=${agentRanges.length})`;
}

function renderViewport() {
  ensurePoolSize();
  const scrollTop = editorPane.scrollTop;
  const firstVisible = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT_PX) - OVERSCAN_ROWS);
  const lastVisible = Math.min(state.lines.length, firstVisible + pooledRows.length);

  lineIndexToPoolSlot.clear();
  for (let slot = 0; slot < pooledRows.length; slot++) {
    const entry = pooledRows[slot];
    const lineIndex = firstVisible + slot;
    if (lineIndex >= lastVisible) {
      entry.row.style.display = "none";
      entry.lineIndex = -1;
      continue;
    }
    entry.row.style.display = "grid";
    entry.row.style.transform = `translateY(${lineIndex * ROW_HEIGHT_PX}px)`;
    entry.lineIndex = lineIndex;
    lineIndexToPoolSlot.set(lineIndex, slot);
    entry.gutter.textContent = String(lineIndex + 1);

    const lineText = state.lines[lineIndex];
    if (entry.renderedText !== lineText) {
      entry.renderedText = lineText;
      const tokens = tokenizeLine(lineText);
      const fragment = document.createDocumentFragment();
      for (const token of tokens) {
        if (!token.cls) {
          fragment.append(document.createTextNode(token.text));
        } else {
          const span = document.createElement("span");
          span.className = token.cls;
          span.textContent = token.text;
          fragment.append(span);
        }
      }
      entry.codeCell.replaceChildren(fragment);
    }
  }

  const { line, col } = offsetToLineCol(state.selectionEnd);
  const caretRect = measureCaretRect(state.selectionEnd);
  const paneRect = editorPane.getBoundingClientRect();
  const relativeX = Math.max(
    GUTTER_WIDTH_PX + CODE_LEFT_PADDING_PX,
    caretRect.left - paneRect.left,
  );
  caretEl.style.transform = `translate(${relativeX}px, ${line * ROW_HEIGHT_PX + 1}px)`;
  metricCaret.textContent = `${state.selectionEnd} (L${line + 1}:C${col + 1})`;
  updateCssHighlights(firstVisible, lastVisible);
}

function attachEditContext() {
  if (!("EditContext" in window)) {
    logEvent("EditContext unavailable; using textarea");
    return false;
  }
  editContext = new EditContext({
    text: state.text,
    selectionStart: state.selectionStart,
    selectionEnd: state.selectionEnd,
  });

  editContext.addEventListener("textupdate", (event) => {
    applyIncrementalEditToLines(event.updateRangeStart, event.updateRangeEnd, event.text);
    state.selectionStart = event.selectionStart;
    state.selectionEnd = event.selectionEnd;
    if (state.composing) {
      state.compositionStart = event.updateRangeStart;
      state.compositionEnd = event.updateRangeStart + event.text.length;
    }
    renderViewport();
    syncEditContextBounds();
    logEvent(
      `editcontext:textupdate [${event.updateRangeStart},${event.updateRangeEnd}] "${event.text}"`,
    );
  });

  editContext.addEventListener("characterboundsupdate", (event) => {
    const bounds = measureCharBoundsForRange(event.rangeStart, event.rangeEnd);
    editContext.updateCharacterBounds(event.rangeStart, bounds);
  });

  editContext.addEventListener("textformatupdate", (event) => {
    state.textFormats = event.getTextFormats().map((fmt) => ({
      rangeStart: fmt.rangeStart,
      rangeEnd: fmt.rangeEnd,
      underlineStyle: fmt.underlineStyle,
      underlineThickness: fmt.underlineThickness,
    }));
    renderViewport();
  });

  editContext.addEventListener("compositionstart", () => {
    state.composing = true;
    state.compositionStart = state.selectionStart;
    state.compositionEnd = state.selectionEnd;
    logEvent("editcontext:compositionstart");
  });

  editContext.addEventListener("compositionend", () => {
    state.composing = false;
    state.textFormats = [];
    logEvent("editcontext:compositionend");
    flushQueuedRemoteEdits();
    renderViewport();
  });

  editorPane.editContext = editContext;
  return true;
}

function setInputMode(nextMode) {
  if (nextMode === "editcontext" && !("EditContext" in window)) {
    nextMode = "textarea";
  }
  state.composing = false;
  state.textFormats = [];
  state.mode = nextMode;
  metricMode.textContent = nextMode;
  modeEditContextBtn.setAttribute("aria-pressed", String(nextMode === "editcontext"));
  modeTextareaBtn.setAttribute("aria-pressed", String(nextMode === "textarea"));

  if (nextMode === "editcontext") {
    if (!editContext) attachEditContext();
    else editorPane.editContext = editContext;
    syncEditContextFull();
    editorPane.focus();
  } else {
    editorPane.editContext = null;
    syncTextareaFull();
    hiddenSink.focus();
  }
  logEvent(`switched input mode -> ${nextMode}`);
}

function isPrintableKey(event) {
  return typeof event.key === "string" && event.key.length === 1;
}

function tryRegisteredShortcut(event) {
  const altGrActive = Boolean(event.getModifierState && event.getModifierState("AltGraph"));
  const primaryModifier = navigator.platform.includes("Mac") ? event.metaKey : event.ctrlKey;

  if (primaryModifier && !event.altKey && event.key.toLowerCase() === "a") {
    event.preventDefault();
    state.selectionStart = 0;
    state.selectionEnd = state.text.length;
    if (state.mode === "editcontext") {
      editContext?.updateSelection(state.selectionStart, state.selectionEnd);
      syncEditContextBounds();
    } else {
      syncTextareaFull();
    }
    state.shortcutsTriggered++;
    metricShortcuts.textContent = String(state.shortcutsTriggered);
    renderViewport();
    return true;
  }

  const testCtrlAltCodes = new Set([
    "Digit2",
    "Digit4",
    "Digit7",
    "Digit8",
    "Digit9",
    "Digit0",
    "Minus",
    "IntlBackslash",
  ]);
  if (event.ctrlKey && event.altKey && testCtrlAltCodes.has(event.code)) {
    if (!altGrActive && !isPrintableKey(event)) {
      event.preventDefault();
      state.shortcutsTriggered++;
      metricShortcuts.textContent = String(state.shortcutsTriggered);
      logEvent(`shortcut handled cleanly on Ctrl+Alt+${event.code}`);
      return true;
    }
    if (altGrActive && !isPrintableKey(event)) {
      return false;
    }
    if (!altGrActive && isPrintableKey(event)) {
      logEvent(`AltGr-like printable "${event.key}" preserved on ${event.code}`);
      return false;
    }
  }
  return false;
}

function handleKeydown(event) {
  const altGr = Boolean(event.getModifierState && event.getModifierState("AltGraph"));
  if (event.altKey || event.ctrlKey || event.metaKey || altGr) {
    logEvent(
      `keydown key="${event.key}" code=${event.code} ctrl=${event.ctrlKey} alt=${event.altKey} meta=${event.metaKey} altGr=${altGr} composing=${event.isComposing}`,
    );
  }

  if (event.isComposing || state.composing || event.keyCode === IME_PROCESSING_KEYCODE) {
    return;
  }

  if (tryRegisteredShortcut(event)) {
    if (isPrintableKey(event) && event.altKey) {
      state.altGrShortcutLeaks++;
      metricAltGr.textContent = String(state.altGrShortcutLeaks);
    }
    return;
  }

  if (state.mode !== "editcontext") return;

  if (event.key === "ArrowLeft") {
    event.preventDefault();
    const nextPos = Math.max(0, state.selectionEnd - 1);
    state.selectionStart = event.shiftKey ? state.selectionStart : nextPos;
    state.selectionEnd = nextPos;
    editContext?.updateSelection(state.selectionStart, state.selectionEnd);
    syncEditContextBounds();
    renderViewport();
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    const nextPos = Math.min(state.text.length, state.selectionEnd + 1);
    state.selectionStart = event.shiftKey ? state.selectionStart : nextPos;
    state.selectionEnd = nextPos;
    editContext?.updateSelection(state.selectionStart, state.selectionEnd);
    syncEditContextBounds();
    renderViewport();
  }
}

function clientPointToOffset(clientX, clientY) {
  const rect = editorPane.getBoundingClientRect();
  const rowIndex = Math.max(
    0,
    Math.min(
      state.lines.length - 1,
      Math.floor((clientY - rect.top + editorPane.scrollTop) / ROW_HEIGHT_PX),
    ),
  );
  const lineText = state.lines[rowIndex];
  const slot = lineIndexToPoolSlot.get(rowIndex);
  if (slot !== undefined && lineText.length > 0) {
    const entry = pooledRows[slot];
    for (let col = 0; col <= lineText.length; col++) {
      const charRange = buildRangeInCell(entry.codeCell, col, Math.min(col + 1, lineText.length));
      if (charRange) {
        const charRect = charRange.getClientRects()[0];
        if (charRect && clientX <= charRect.left + charRect.width / 2) {
          return state.lineStarts[rowIndex] + col;
        }
      }
    }
    return state.lineStarts[rowIndex] + lineText.length;
  }
  const col = Math.max(
    0,
    Math.min(
      lineText.length,
      Math.round(
        (clientX - rect.left - GUTTER_WIDTH_PX - CODE_LEFT_PADDING_PX) / CHAR_WIDTH_FALLBACK_PX,
      ),
    ),
  );
  return state.lineStarts[rowIndex] + col;
}

editorPane.addEventListener("keydown", handleKeydown);
editorPane.addEventListener("beforeinput", (event) => {
  if (state.mode !== "editcontext" || state.composing || event.isComposing) return;
  if (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") {
    event.preventDefault();
    const from = Math.min(state.selectionStart, state.selectionEnd);
    const to = Math.max(state.selectionStart, state.selectionEnd);
    applyLocalEdit(from, to, "\n", from + 1);
  }
});

editorPane.addEventListener("copy", (event) => {
  if (state.mode !== "editcontext") return;
  const from = Math.min(state.selectionStart, state.selectionEnd);
  const to = Math.max(state.selectionStart, state.selectionEnd);
  if (to <= from) return;
  event.preventDefault();
  event.clipboardData?.setData("text/plain", state.text.slice(from, to));
  logEvent(`editcontext:copy ${to - from} chars`);
});

editorPane.addEventListener("cut", (event) => {
  if (state.mode !== "editcontext") return;
  const from = Math.min(state.selectionStart, state.selectionEnd);
  const to = Math.max(state.selectionStart, state.selectionEnd);
  if (to <= from) return;
  event.preventDefault();
  event.clipboardData?.setData("text/plain", state.text.slice(from, to));
  applyLocalEdit(from, to, "", from);
  logEvent(`editcontext:cut ${to - from} chars`);
});

editorPane.addEventListener("paste", (event) => {
  if (state.mode !== "editcontext") return;
  const pasted = event.clipboardData?.getData("text/plain");
  if (typeof pasted !== "string") return;
  event.preventDefault();
  const normalized = pasted.replaceAll("\r\n", "\n");
  const from = Math.min(state.selectionStart, state.selectionEnd);
  const to = Math.max(state.selectionStart, state.selectionEnd);
  applyLocalEdit(from, to, normalized, from + normalized.length);
  logEvent(`editcontext:paste ${normalized.length} chars`);
});

editorPane.addEventListener("scroll", () => {
  renderViewport();
  if (state.mode === "editcontext") syncEditContextBounds();
  else positionTextareaAtCaret();
});

window.addEventListener("resize", () => {
  renderViewport();
  if (state.mode === "editcontext") syncEditContextBounds();
  else positionTextareaAtCaret();
});

editorPane.addEventListener("mousedown", (event) => {
  event.preventDefault();
  const offset = clientPointToOffset(event.clientX, event.clientY);
  state.dragging = true;
  state.selectionStart = event.shiftKey ? state.selectionStart : offset;
  state.selectionEnd = offset;
  if (state.mode === "editcontext") {
    editContext?.updateSelection(state.selectionStart, state.selectionEnd);
    syncEditContextBounds();
    editorPane.focus();
  } else {
    syncTextareaFull();
    hiddenSink.focus();
  }
  renderViewport();
});

window.addEventListener("mousemove", (event) => {
  if (!state.dragging) return;
  const offset = clientPointToOffset(event.clientX, event.clientY);
  if (offset === state.selectionEnd) return;
  state.selectionEnd = offset;
  if (state.mode === "editcontext") {
    editContext?.updateSelection(state.selectionStart, state.selectionEnd);
    syncEditContextBounds();
  } else {
    syncTextareaFull();
  }
  renderViewport();
});

window.addEventListener("mouseup", () => {
  state.dragging = false;
});

hiddenSink.addEventListener("input", () => {
  if (state.mode !== "textarea") return;
  state.text = hiddenSink.value;
  state.selectionStart = hiddenSink.selectionStart;
  state.selectionEnd = hiddenSink.selectionEnd;
  recomputeLineStarts();
  renderViewport();
  positionTextareaAtCaret();
  logEvent(`textarea:input len=${state.text.length} caret=${state.selectionEnd}`);
});

document.addEventListener("selectionchange", () => {
  if (state.mode !== "textarea" || document.activeElement !== hiddenSink) return;
  if (
    hiddenSink.selectionStart === state.selectionStart &&
    hiddenSink.selectionEnd === state.selectionEnd
  ) {
    return;
  }
  state.selectionStart = hiddenSink.selectionStart;
  state.selectionEnd = hiddenSink.selectionEnd;
  renderViewport();
  positionTextareaAtCaret();
});

hiddenSink.addEventListener("compositionstart", () => {
  state.composing = true;
  state.compositionStart = hiddenSink.selectionStart;
  state.compositionEnd = hiddenSink.selectionEnd;
  logEvent("textarea:compositionstart");
});

hiddenSink.addEventListener("compositionend", () => {
  state.composing = false;
  logEvent("textarea:compositionend");
  flushQueuedRemoteEdits();
  renderViewport();
});

modeEditContextBtn.addEventListener("click", () => setInputMode("editcontext"));
modeTextareaBtn.addEventListener("click", () => setInputMode("textarea"));

document.getElementById("loadSmallBtn").addEventListener("click", () => {
  loadDocument(SMALL_SAMPLE);
});

document.getElementById("loadLargeBtn").addEventListener("click", () => {
  loadDocument(buildLargeDocument(50_000));
});

document.getElementById("injectRemoteBtn").addEventListener("click", injectRemoteEditAboveCaret);
document.getElementById("injectDelayedBtn").addEventListener("click", () => {
  logEvent("scheduled remote edit in 3s...");
  setTimeout(injectRemoteEditAboveCaret, 3000);
});

async function runFrameBenchmark() {
  if (state.lines.length < 50_000) {
    loadDocument(buildLargeDocument(50_000));
  }
  const jumpSamples = [];
  const maxScrollTop = Math.max(1, (state.lines.length - 80) * ROW_HEIGHT_PX);
  for (let frame = 0; frame < 100; frame++) {
    const start = performance.now();
    editorPane.scrollTop = Math.floor((frame / 99) * maxScrollTop);
    renderViewport();
    linePool.getBoundingClientRect();
    jumpSamples.push(performance.now() - start);
  }
  jumpSamples.sort((a, b) => a - b);
  const jumpP50 = Number(jumpSamples[50].toFixed(2));
  const jumpP99 = Number(jumpSamples[99].toFixed(2));

  const wheelSamples = [];
  editorPane.scrollTop = 20_000 * ROW_HEIGHT_PX;
  renderViewport();
  linePool.getBoundingClientRect();
  for (let frame = 0; frame < 100; frame++) {
    const start = performance.now();
    editorPane.scrollTop += ROW_HEIGHT_PX * 3;
    renderViewport();
    linePool.getBoundingClientRect();
    wheelSamples.push(performance.now() - start);
  }
  wheelSamples.sort((a, b) => a - b);
  const wheelP50 = Number(wheelSamples[50].toFixed(2));
  const wheelP99 = Number(wheelSamples[99].toFixed(2));
  metricFrame.textContent = `${wheelP50}/${wheelP99} (jump ${jumpP50}) ms`;

  const midLine = 25_000;
  editorPane.scrollTop = midLine * ROW_HEIGHT_PX;
  const insertBase = state.lineStarts[midLine];
  state.selectionStart = insertBase;
  state.selectionEnd = insertBase;
  renderViewport();

  const typeSamples = [];
  for (let step = 0; step < 50; step++) {
    const start = performance.now();
    const pos = state.selectionEnd;
    applyIncrementalEditToLines(pos, pos, "x");
    state.selectionStart = pos + 1;
    state.selectionEnd = pos + 1;
    if (state.mode === "editcontext" && editContext) {
      editContext.updateText(pos, pos, "x");
      editContext.updateSelection(state.selectionStart, state.selectionEnd);
      syncEditContextBounds();
    } else {
      syncTextareaFull();
    }
    renderViewport();
    linePool.getBoundingClientRect();
    typeSamples.push(performance.now() - start);
  }
  typeSamples.sort((a, b) => a - b);
  const typeP50 = Number(typeSamples[25].toFixed(2));
  const typeP99 = Number(typeSamples[49].toFixed(2));
  metricType.textContent = `${typeP50} / ${typeP99} ms`;

  logEvent(
    `bench 50k: wheel=${wheelP50}/${wheelP99}ms jump=${jumpP50}/${jumpP99}ms type@25k=${typeP50}/${typeP99}ms`,
  );
  return { wheelP50, wheelP99, jumpP50, jumpP99, typeP50, typeP99 };
}

async function pingSqlite(customContent) {
  if (!window.spikeBridge) {
    metricSqlite.textContent = "no bridge";
    return null;
  }
  const payloadContent = typeof customContent === "string" ? customContent : state.text;
  const response = await window.spikeBridge.pingSqlite({
    id: "spike-doc",
    revision: state.remoteEditCount + 1,
    content: payloadContent,
  });
  metricSqlite.textContent = `${response.journalMode} (sync=${response.synchronous}) · ${response.elapsedMs}ms · ${response.stored.byte_length}B`;
  logEvent(
    `sqlite utilityProcess ok: ${response.journalMode} ${response.stored.byte_length}B in ${response.elapsedMs}ms`,
  );
  return response;
}

document.getElementById("benchBtn").addEventListener("click", () => {
  void runFrameBenchmark();
});
document.getElementById("sqliteBtn").addEventListener("click", () => {
  void pingSqlite();
});

window.__spikeApi = {
  getState: () => ({
    mode: state.mode,
    text: state.text,
    lineCount: state.lines.length,
    selectionStart: state.selectionStart,
    selectionEnd: state.selectionEnd,
    composing: state.composing,
    altGrShortcutLeaks: state.altGrShortcutLeaks,
    shortcutsTriggered: state.shortcutsTriggered,
    hasEditContext: "EditContext" in window,
    activeElementId: document.activeElement?.id ?? "",
    searchHighlightCount:
      typeof CSS !== "undefined" && "highlights" in CSS
        ? (CSS.highlights.get("editor-search")?.size ?? 0)
        : 0,
    selectionHighlightCount:
      typeof CSS !== "undefined" && "highlights" in CSS
        ? (CSS.highlights.get("editor-selection")?.size ?? 0)
        : 0,
  }),
  setInputMode,
  loadDocument,
  setSelection: (start, end) => {
    state.selectionStart = start;
    state.selectionEnd = end;
    renderViewport();
    if (state.mode === "editcontext") {
      editContext?.updateSelection(start, end);
      syncEditContextBounds();
    } else {
      syncTextareaFull();
    }
  },
  injectRemoteEditAboveCaret,
  runFrameBenchmark,
  pingSqlite,
};

ensurePoolSize();
recomputeLineStarts();
setInputMode(state.mode);
renderViewport();

if (window.spikeBridge) {
  window.spikeBridge.getRuntimeInfo().then((info) => {
    runtimeChip.textContent = `Electron ${info.electron} · Chromium ${info.chrome} · Node ${info.node} (${info.platform})`;
  });
  void pingSqlite();
}
