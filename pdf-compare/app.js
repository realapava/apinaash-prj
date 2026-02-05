/**
 * PDF Compare — 100% local.
 * All processing runs in your browser. No document data is sent to any server.
 */

(function () {
  'use strict';

  // PDF.js: use legacy build so worker works without a separate worker file (better for local/offline)
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  const DMP = typeof diff_match_patch !== 'undefined' ? diff_match_patch : null;

  const state = {
    pdfA: null,
    pdfB: null,
    numPagesA: 0,
    numPagesB: 0,
    currentPageA: 1,
    currentPageB: 1,
    textA: '',
    textB: '',
    reportHtml: '',
    pageDataA: {},
    pageDataB: {},
    changeList: [],
    tooltipChangeIndex: -1,
    selectedChangeIndex: -1
  };

  const els = {
    inputA: document.getElementById('pdf-a'),
    inputB: document.getElementById('pdf-b'),
    nameA: document.getElementById('name-a'),
    nameB: document.getElementById('name-b'),
    compareBtn: document.getElementById('compare-btn'),
    canvasA: document.getElementById('canvas-a'),
    canvasB: document.getElementById('canvas-b'),
    pageInfoA: document.getElementById('page-info-a'),
    pageInfoB: document.getElementById('page-info-b'),
    prevA: document.getElementById('prev-a'),
    nextA: document.getElementById('next-a'),
    prevB: document.getElementById('prev-b'),
    nextB: document.getElementById('next-b'),
    tabViewer: document.getElementById('tab-viewer'),
    tabDiff: document.getElementById('tab-diff'),
    tabChanges: document.getElementById('tab-changes'),
    tabReport: document.getElementById('tab-report'),
    panelViewer: document.getElementById('panel-viewer'),
    panelDiff: document.getElementById('panel-diff'),
    panelChanges: document.getElementById('panel-changes'),
    panelReport: document.getElementById('panel-report'),
    diffLeft: document.getElementById('diff-left'),
    diffRight: document.getElementById('diff-right'),
    reportContent: document.getElementById('report-content'),
    exportReport: document.getElementById('export-report'),
    panelsContainer: document.getElementById('panels-container'),
    overlayA: document.getElementById('overlay-a'),
    overlayB: document.getElementById('overlay-b'),
    diffTooltip: document.getElementById('diff-tooltip')
  };

  // User preference: hide export report and avoid dumping full diffs
  if (els.exportReport) {
    els.exportReport.style.display = 'none';
    els.exportReport.disabled = true;
  }

  function enableCompare() {
    els.compareBtn.disabled = !(els.inputA.files?.length && els.inputB.files?.length);
  }

  els.inputA.addEventListener('change', function () {
    els.nameA.textContent = this.files?.[0]?.name ?? 'No file chosen';
    enableCompare();
  });
  els.inputB.addEventListener('change', function () {
    els.nameB.textContent = this.files?.[0]?.name ?? 'No file chosen';
    enableCompare();
  });

  function loadPdf(file) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () {
        pdfjsLib.getDocument({ data: reader.result }).promise.then(resolve, reject);
      };
      reader.onerror = () => reject(new Error('Failed to read file'));
      reader.readAsArrayBuffer(file);
    });
  }

  function renderPage(pdfDoc, pageNum, canvas) {
    return pdfDoc.getPage(pageNum).then(function (page) {
      const viewport = page.getViewport({ scale: RENDER_SCALE });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext('2d');
      return page.render({ canvasContext: ctx, viewport }).promise;
    });
  }

  const RENDER_SCALE = 1.5;

  function extractTextFromPdf(pdfDoc, pageDataOut) {
    const numPages = pdfDoc.numPages;
    let full = '';
    let chain = Promise.resolve();
    for (let i = 1; i <= numPages; i++) {
      const p = i;
      chain = chain.then(function () {
        return pdfDoc.getPage(p).then(function (page) {
          const viewport = page.getViewport({ scale: RENDER_SCALE });
          return page.getTextContent().then(function (content) {
            const items = content.items.map(function (it) {
              return { str: it.str, transform: it.transform, width: it.width, height: it.height };
            });
            const pageText = items.map(function (it) { return it.str; }).join('');
            if (pageDataOut) pageDataOut[p] = { text: pageText, items: items, viewport: viewport };
            full += '--- Page ' + p + ' ---\n' + pageText + '\n\n';
          });
        });
      });
    }
    return chain.then(function () { return full; });
  }

  /** Get bounding box in canvas pixels for a text snippet on a page. */
  function getBboxForText(pageData, text) {
    if (!pageData || !pageData.items || !pageData.items.length || !text) return null;
    var textNorm = text.trim().replace(/\r\n/g, '\n');
    var pageText = pageData.text;
    var idx = pageText.indexOf(textNorm);
    if (idx < 0 && textNorm.length > 20) idx = pageText.indexOf(textNorm.substring(0, 80));
    if (idx < 0) {
      var firstLine = textNorm.split('\n')[0];
      if (firstLine && firstLine.length > 1) idx = pageText.indexOf(firstLine);
    }
    if (idx < 0) return null;
    var len = Math.min(textNorm.length, pageText.length - idx);
    var items = pageData.items;
    var viewport = pageData.viewport;
    var scale = viewport.scale;
    var vh = viewport.height;
    var end = idx + len;
    var charCount = 0;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var str = item.str || '';
      var itemStart = charCount;
      var itemEnd = charCount + str.length;
      charCount = itemEnd;
      if (itemEnd <= idx || itemStart >= end) continue;
      var t = item.transform;
      var x = t && t[4] != null ? t[4] : 0;
      var y = t && t[5] != null ? t[5] : 0;
      var w = item.width != null && item.width > 0 ? item.width : 1;
      var h = item.height != null && item.height > 0 ? item.height : 1;
      var left = x * scale;
      var top = vh - (y + h) * scale;
      if (left < minX) minX = left;
      if (top < minY) minY = top;
      if (left + w * scale > maxX) maxX = left + w * scale;
      if (top + h * scale > maxY) maxY = top + h * scale;
    }
    if (minX === Infinity) return null;
    return { left: minX, top: minY, width: maxX - minX, height: maxY - minY };
  }

  function updateViewer() {
    if (!state.pdfA || !state.pdfB) return;
    const pA = Math.max(1, Math.min(state.currentPageA, state.numPagesA));
    const pB = Math.max(1, Math.min(state.currentPageB, state.numPagesB));
    state.currentPageA = pA;
    state.currentPageB = pB;
    renderPage(state.pdfA, pA, els.canvasA).then(function () { updateHighlights(); });
    renderPage(state.pdfB, pB, els.canvasB).then(function () { updateHighlights(); });
    els.pageInfoA.textContent = 'Page ' + pA + ' / ' + state.numPagesA;
    els.pageInfoB.textContent = 'Page ' + pB + ' / ' + state.numPagesB;
    els.prevA.disabled = pA <= 1;
    els.nextA.disabled = pA >= state.numPagesA;
    els.prevB.disabled = pB <= 1;
    els.nextB.disabled = pB >= state.numPagesB;
  }

  var MAX_HIGHLIGHT_AREA_RATIO = 0.15;

  function updateHighlights() {
    if (!els.overlayA || !els.overlayB) return;
    els.overlayA.innerHTML = '';
    els.overlayB.innerHTML = '';
    var pA = state.currentPageA;
    var pB = state.currentPageB;
    var canvasAEl = els.canvasA;
    var canvasBEl = els.canvasB;
    var clientWA = canvasAEl ? canvasAEl.clientWidth : 0;
    var clientHA = canvasAEl ? canvasAEl.clientHeight : 0;
    var clientWB = canvasBEl ? canvasBEl.clientWidth : 0;
    var clientHB = canvasBEl ? canvasBEl.clientHeight : 0;
    var maxAreaA = (clientWA * clientHA) * MAX_HIGHLIGHT_AREA_RATIO;
    var maxAreaB = (clientWB * clientHB) * MAX_HIGHLIGHT_AREA_RATIO;
    var highlightCountA = 0, highlightCountB = 0;
    state.changeList.forEach(function (change, idx) {
      if (change.pageA === pA && change.bboxA && canvasAEl) {
        var scaleXA = canvasAEl.width > 0 ? clientWA / canvasAEl.width : 1;
        var scaleYA = canvasAEl.height > 0 ? clientHA / canvasAEl.height : 1;
        var areaA = (change.bboxA.width * scaleXA) * (change.bboxA.height * scaleYA);
        if (areaA <= maxAreaA) {
          var div = document.createElement('div');
          div.className = 'diff-highlight';
          div.setAttribute('data-change-index', idx);
          div.setAttribute('data-selected', idx === state.selectedChangeIndex ? 'true' : 'false');
          div.style.left = (change.bboxA.left * scaleXA) + 'px';
          div.style.top = (change.bboxA.top * scaleYA) + 'px';
          div.style.width = Math.max(2, change.bboxA.width * scaleXA) + 'px';
          div.style.height = Math.max(2, change.bboxA.height * scaleYA) + 'px';
          div.style.zIndex = idx;
          // Dynamic z-index on hover for close highlights
          div.addEventListener('mouseenter', function() { div.style.zIndex = 50; });
          div.addEventListener('mouseleave', function() { div.style.zIndex = idx; });
          els.overlayA.appendChild(div);
          highlightCountA++;
        }
      }
      if (change.pageB === pB && change.bboxB && canvasBEl) {
        var scaleXB = canvasBEl.width > 0 ? clientWB / canvasBEl.width : 1;
        var scaleYB = canvasBEl.height > 0 ? clientHB / canvasBEl.height : 1;
        var areaB = (change.bboxB.width * scaleXB) * (change.bboxB.height * scaleYB);
        if (areaB <= maxAreaB) {
          var divB = document.createElement('div');
          divB.className = 'diff-highlight';
          divB.setAttribute('data-change-index', idx);
          divB.setAttribute('data-selected', idx === state.selectedChangeIndex ? 'true' : 'false');
          divB.style.left = (change.bboxB.left * scaleXB) + 'px';
          divB.style.top = (change.bboxB.top * scaleYB) + 'px';
          divB.style.width = Math.max(2, change.bboxB.width * scaleXB) + 'px';
          divB.style.height = Math.max(2, change.bboxB.height * scaleYB) + 'px';
          divB.style.zIndex = idx;
          // Dynamic z-index on hover for close highlights\n          divB.addEventListener('mouseenter', function() { divB.style.zIndex = 50; });
          divB.addEventListener('mouseleave', function() { divB.style.zIndex = idx; });
          els.overlayB.appendChild(divB);
          highlightCountB++;
        }
      }
    });
    if (highlightCountA > 0 || highlightCountB > 0) {
      console.log('Highlights created: A=' + highlightCountA + ', B=' + highlightCountB);
    }
  }

  function showDiffTooltip(changeIndex, event) {
    var change = state.changeList[changeIndex];
    if (!change || !els.diffTooltip) return;
    if (state.tooltipChangeIndex === changeIndex && !els.diffTooltip.hidden) {
      positionTooltip(event);
      return;
    }
    state.tooltipChangeIndex = changeIndex;
    
    // Format text for readability: fix spacing, punctuation, and newlines
    function formatText(s) {
      if (!s) return '—';
      
      // Split by paragraph breaks to preserve structure
      var paragraphs = s.trim().split(/\n\n+/);
      
      var formatted = paragraphs.map(function(para) {
        var t = para.trim();
        if (!t) return '';
        // Within each paragraph: normalize line breaks and spaces
        t = t.replace(/\n/g, ' ');      // Line breaks to spaces
        t = t.replace(/\s+/g, ' ');     // Collapse multiple spaces
        // Fix spacing around punctuation
        t = t.replace(/\s+([.,;:!?])/g, '$1');    // No space before punctuation
        t = t.replace(/([.!?])\s*/g, '$1 ');      // Single space after sentence punctuation
        t = t.replace(/\s+([\)])/g, '$1');        // No space before closing paren
        t = t.replace(/([\(])\s+/g, '$1');        // No space after opening paren
        t = t.replace(/\(([^\s])/g, '( $1');      // Space after opening paren if needed
        t = t.replace(/([^\s])\)/g, '$1 )');      // Space before closing paren if needed
        return t;
      }).filter(Boolean).join('\n\n');
      
      // Ensure sentence case if starting with lowercase
      if (formatted.length > 3 && formatted.match(/^[a-z]/)) {
        formatted = formatted.charAt(0).toUpperCase() + formatted.slice(1);
      }
      return formatted;
    }
    
    // Trim long snippets but preserve readability
    function trimSnippet(s, maxChars) {
      var formatted = formatText(s);
      if (formatted.length > maxChars) {
        // Find a good break point (space)
        var truncated = formatted.slice(0, maxChars);
        var lastSpace = truncated.lastIndexOf(' ');
        if (lastSpace > maxChars * 0.7) {
          return truncated.slice(0, lastSpace) + '…';
        }
        return truncated.trim() + '…';
      }
      return formatted;
    }
    
    var a = trimSnippet(change.valueA, 220);
    var b = trimSnippet(change.valueB, 220);
    var title = 'Change';
    if (change.pageA || change.pageB) title += ' — ' + (change.pageA ? 'A: p' + change.pageA : '') + (change.pageB ? (change.pageA ? ' | ' : ' — ') + 'B: p' + change.pageB : '');
    var html = '<div class="diff-tooltip-title">' + escapeHtml(title) + '</div>';
    html += '<div class="diff-tooltip-row">';
    html += '<div class="diff-tooltip-label">Document A</div><div class="diff-tooltip-value diff-tooltip-value--a">' + escapeHtml(a) + '</div>';
    html += '</div>';
    html += '<div class="diff-tooltip-row" style="margin-top:0.35rem;">';
    html += '<div class="diff-tooltip-label">Document B</div><div class="diff-tooltip-value diff-tooltip-value--b">' + escapeHtml(b) + '</div>';
    html += '</div>';
    els.diffTooltip.innerHTML = html;
    // mark tooltip with the change index so we can toggle expand
    els.diffTooltip.setAttribute('data-change-index', changeIndex);
    els.diffTooltip.setAttribute('data-expanded', 'false');
    els.diffTooltip.hidden = false;
    positionTooltip(event);
  }

  // Toggle expanded/full view for the tooltip
  function setTooltipExpanded(expanded) {
    if (!els.diffTooltip) return;
    els.diffTooltip.setAttribute('data-expanded', expanded ? 'true' : 'false');
    if (expanded) {
      els.diffTooltip.classList.add('expanded');
      els.diffTooltip.style.pointerEvents = 'auto';
    } else {
      els.diffTooltip.classList.remove('expanded');
      els.diffTooltip.style.pointerEvents = 'none';
    }
  }

  function positionTooltip(event) {
    if (!els.diffTooltip || els.diffTooltip.hidden) return;
    var x = event.clientX;
    var y = event.clientY;
    var gap = 12;
    var rect = els.diffTooltip.getBoundingClientRect();
    var w = rect.width;
    var h = rect.height;
    var left = x + gap;
    var top = y + gap;
    if (left + w > window.innerWidth) left = x - w - gap;
    if (top + h > window.innerHeight) top = y - h - gap;
    if (left < 0) left = gap;
    if (top < 0) top = gap;
    els.diffTooltip.style.left = left + 'px';
    els.diffTooltip.style.top = top + 'px';
  }

  function hideDiffTooltip() {
    state.tooltipChangeIndex = -1;
    if (els.diffTooltip) els.diffTooltip.hidden = true;
  }

  function escapeHtml(s) {
    const div = document.createElement('div');
    div.textContent = s;
    return div.innerHTML;
  }

  /** Find which page a piece of text comes from (text has "--- Page N ---" markers). */
  function getPageForSnippet(fullText, snippet) {
    if (!snippet || !fullText) return null;
    var idx = fullText.indexOf(snippet);
    if (idx < 0 && snippet.length > 20) {
      idx = fullText.indexOf(snippet.substring(0, 100));
    }
    if (idx < 0) {
      var firstLine = snippet.split('\n')[0];
      if (firstLine && firstLine.length > 2) idx = fullText.indexOf(firstLine);
    }
    if (idx < 0) return null;
    var before = fullText.substring(0, idx);
    var match = before.match(/--- Page (\d+) ---/g);
    return match ? parseInt(match[match.length - 1].replace(/\D/g, ''), 10) : 1;
  }

  function diffToHtml(textA, textB) {
    if (!DMP) return { left: escapeHtml(textA), right: escapeHtml(textB) };
    const dmp = new DMP();
    const diffs = dmp.diff_main(textA, textB);
    dmp.diff_cleanupSemantic(diffs);
    let leftHtml = '';
    let rightHtml = '';
    diffs.forEach(function (part) {
      const esc = escapeHtml(part[1]);
      if (part[0] === 0) {
        leftHtml += esc;
        rightHtml += esc;
      } else if (part[0] === -1) {
        leftHtml += '<span class="del">' + esc + '</span>';
      } else {
        rightHtml += '<span class="ins">' + esc + '</span>';
      }
    });
    return { left: leftHtml, right: rightHtml };
  }

  function getDiffPairs() {
    if (state.textA === state.textB || !DMP) return [];
    var dmp = new DMP();
    try {
      var charDiffs = dmp.diff_main(state.textA, state.textB);
      dmp.diff_cleanupSemantic(charDiffs);

      var pairs = [];
      
      // Apply sub-diffing to all changes for maximum granularity
      for (var i = 0; i < charDiffs.length; i++) {
        var part = charDiffs[i];
        var type = part[0];
        var text = part[1] || '';
        
        if (type === -1) {
          // Deletion: look ahead for matching insertion
          var next = i + 1 < charDiffs.length ? charDiffs[i + 1] : null;
          if (next && next[0] === 1) {
            // Pair: deletion followed by insertion - apply sub-diff
            var textA = text;
            var textB = next[1];
            
            try {
              var subDmp = new DMP();
              var subDiffs = subDmp.diff_main(textA, textB);
              subDmp.diff_cleanupSemantic(subDiffs);
              
              // Extract granular changes from sub-diffs
              for (var j = 0; j < subDiffs.length; j++) {
                var subPart = subDiffs[j];
                var subType = subPart[0];
                var subText = subPart[1] || '';
                
                if (subType === -1) {
                  var subNext = j + 1 < subDiffs.length ? subDiffs[j + 1] : null;
                  if (subNext && subNext[0] === 1) {
                    var subA = subText.trim();
                    var subB = subNext[1].trim();
                    if (subA || subB) {
                      pairs.push({
                        valueA: subA,
                        valueB: subB,
                        rawA: subText,
                        rawB: subNext[1]
                      });
                    }
                    j++;
                  } else if (subText.trim()) {
                    pairs.push({
                      valueA: subText.trim(),
                      valueB: '',
                      rawA: subText,
                      rawB: ''
                    });
                  }
                } else if (subType === 1 && subText.trim()) {
                  pairs.push({
                    valueA: '',
                    valueB: subText.trim(),
                    rawA: '',
                    rawB: subText
                  });
                }
              }
            } catch (e) {
              // Fallback: treat as simple pair
              if (text.trim() || next[1].trim()) {
                pairs.push({
                  valueA: text.trim(),
                  valueB: next[1].trim(),
                  rawA: text,
                  rawB: next[1]
                });
              }
            }
            i++; // Skip the insertion we just processed
          } else if (text.trim()) {
            // Isolated deletion - also apply sub-diff to catch internal structure
            try {
              var subDmp2 = new DMP();
              // Compare against empty string to find components
              var subDiffs2 = subDmp2.diff_main(text, '');
              subDmp2.diff_cleanupSemantic(subDiffs2);
              
              for (var k = 0; k < subDiffs2.length; k++) {
                if (subDiffs2[k][0] === -1 && subDiffs2[k][1].trim()) {
                  pairs.push({
                    valueA: subDiffs2[k][1].trim(),
                    valueB: '',
                    rawA: subDiffs2[k][1],
                    rawB: ''
                  });
                }
              }
            } catch (e) {
              // Fallback: just add the deletion
              pairs.push({
                valueA: text.trim(),
                valueB: '',
                rawA: text,
                rawB: ''
              });
            }
          }
        } else if (type === 1 && text.trim()) {
          // Isolated insertion - apply sub-diff
          try {
            var subDmp3 = new DMP();
            var subDiffs3 = subDmp3.diff_main('', text);
            subDmp3.diff_cleanupSemantic(subDiffs3);
            
            for (var m = 0; m < subDiffs3.length; m++) {
              if (subDiffs3[m][0] === 1 && subDiffs3[m][1].trim()) {
                pairs.push({
                  valueA: '',
                  valueB: subDiffs3[m][1].trim(),
                  rawA: '',
                  rawB: subDiffs3[m][1]
                });
              }
            }
          } catch (e) {
            // Fallback: just add the insertion
            pairs.push({
              valueA: '',
              valueB: text.trim(),
              rawA: '',
              rawB: text
            });
          }
        }
      }
      
      return pairs;
    } catch (e) {
      return [];
    }
  }

  function buildChangeList(pairs) {
    state.changeList = [];
    var withBboxCount = 0;
    pairs.forEach(function (pair) {
      // Each pair is already granular from getDiffPairs word-level extraction
      var rawA = pair.rawA || '';
      var rawB = pair.rawB || '';
      
      var pageA = rawA.trim() ? getPageForSnippet(state.textA, rawA) : null;
      var pageB = rawB.trim() ? getPageForSnippet(state.textB, rawB) : null;
      var bboxA = pageA && state.pageDataA[pageA] ? getBboxForText(state.pageDataA[pageA], rawA) : null;
      var bboxB = pageB && state.pageDataB[pageB] ? getBboxForText(state.pageDataB[pageB], rawB) : null;
      
      if (bboxA || bboxB) withBboxCount++;
      
      state.changeList.push({
        valueA: pair.valueA,
        valueB: pair.valueB,
        pageA: pageA || 1,
        pageB: pageB || 1,
        bboxA: bboxA,
        bboxB: bboxB
      });
    });

  }

  function buildChangesListHtml() {
    if (!state.changeList || !state.changeList.length) {
      return '<p style="padding: 1rem; color: var(--text-muted);">No changes detected.</p>';
    }
    
    // Format text for display
    function formatForDisplay(s) {
      if (!s) return '—';
      
      // Split by paragraph breaks to preserve structure
      var paragraphs = s.trim().split(/\n\n+/);
      
      var formatted = paragraphs.map(function(para) {
        var t = para.trim();
        if (!t) return '';
        // Within each paragraph: normalize line breaks and spaces
        t = t.replace(/\n/g, ' ');      // Line breaks to spaces
        t = t.replace(/\s+/g, ' ');     // Collapse multiple spaces
        // Fix spacing around punctuation
        t = t.replace(/\s+([.,;:!?])/g, '$1');    // No space before punctuation
        t = t.replace(/([.!?])\s*/g, '$1 ');      // Single space after sentence punctuation
        t = t.replace(/\s+([\)])/g, '$1');        // No space before closing paren
        t = t.replace(/([\(])\s+/g, '$1');        // No space after opening paren
        t = t.replace(/\(([^\s])/g, '( $1');      // Space after opening paren if needed
        t = t.replace(/([^\s])\)/g, '$1 )');      // Space before closing paren if needed
        return t;
      }).filter(Boolean).join('\n\n');
      
      // Capitalize first letter if lowercase
      if (formatted.length > 0 && formatted.match(/^[a-z]/)) {
        formatted = formatted.charAt(0).toUpperCase() + formatted.slice(1);
      }
      return formatted;
    }
    
    var html = '<div class="changes-list-header">Found ' + state.changeList.length + ' change' + (state.changeList.length !== 1 ? 's' : '') + '</div>';
    html += '<div class="changes-list-items">';
    state.changeList.forEach(function(change, idx) {
      var displayA = formatForDisplay(change.valueA);
      var displayB = formatForDisplay(change.valueB);
      html += '<div class="change-item" data-change-index="' + idx + '">';
      html += '<div class="change-num">#' + (idx + 1) + '</div>';
      html += '<div class="change-content">';
      html += '<div class="change-pair">';
      html += '<div class="change-col change-col--a">';
      html += '<div class="change-col-label">A</div>';
      html += '<div class="change-col-text">' + escapeHtml(displayA) + '</div>';
      html += '</div>';
      html += '<div class="change-col change-col--b">';
      html += '<div class="change-col-label">B</div>';
      html += '<div class="change-col-text">' + escapeHtml(displayB) + '</div>';
      html += '</div>';
      html += '</div>';
      if (change.pageA || change.pageB) {
        html += '<div class="change-pages">Pages: ' + (change.pageA || '—') + ' → ' + (change.pageB || '—') + '</div>';
      }
      html += '</div></div>';
    });
    html += '</div>';
    return html;
  }

  function buildReportHtml() {
    const same = state.textA === state.textB;
    const nameA = escapeHtml(els.inputA.files?.[0]?.name || '—');
    const nameB = escapeHtml(els.inputB.files?.[0]?.name || '—');

    let html = '<header class="report-header">';
    html += '<h2 class="report-title">PDF Compare Report</h2>';
    html += '<p class="report-subtitle">Generated locally — no data was sent to any server.</p>';
    html += '</header>';

    html += '<section class="report-summary">';
    html += '<div class="report-summary-grid">';
    html += '<div class="report-card"><span class="report-card-label">Document A</span><span class="report-card-value">' + nameA + '</span></div>';
    html += '<div class="report-card"><span class="report-card-label">Document B</span><span class="report-card-value">' + nameB + '</span></div>';
    html += '<div class="report-card"><span class="report-card-label">Pages (A)</span><span class="report-card-value">' + state.numPagesA + '</span></div>';
    html += '<div class="report-card"><span class="report-card-label">Pages (B)</span><span class="report-card-value">' + state.numPagesB + '</span></div>';
    html += '</div>';
    html += '<div class="report-result ' + (same ? 'report-result-same' : 'report-result-diff') + '">';
    html += same ? '✓ Documents are identical' : '⊕ Differences found';
    html += '</div>';
    html += '</section>';

    if (!same && state.changeList.length) {
      html += '<section class="report-diff-section">';
      html += '<p class="report-changes-intro"><strong>' + state.changeList.length + ' difference' + (state.changeList.length !== 1 ? 's' : '') + ' found.</strong> Click any change below to navigate to it in the PDFs. If it spans a different page, you will be taken to that page automatically.</p>';
      
      // Add changes list to report
      html += '<div class="report-changes-list">';
      // Format text for display
      function formatForDisplay(s) {
        if (!s) return '—';
        var paragraphs = s.trim().split(/\n\n+/);
        var formatted = paragraphs.map(function(para) {
          var t = para.trim();
          if (!t) return '';
          t = t.replace(/\n/g, ' ');
          t = t.replace(/\s+/g, ' ');
          t = t.replace(/\s+([.,;:!?])/g, '$1');
          t = t.replace(/([.!?])\s*/g, '$1 ');
          t = t.replace(/\s+([\)])/g, '$1');
          t = t.replace(/([\(])\s+/g, '$1');
          t = t.replace(/\(([^\s])/g, '( $1');
          t = t.replace(/([^\s])\)/g, '$1 )');
          return t;
        }).filter(Boolean).join('\n\n');
        if (formatted.length > 0 && formatted.match(/^[a-z]/)) {
          formatted = formatted.charAt(0).toUpperCase() + formatted.slice(1);
        }
        return formatted;
      }
      
      state.changeList.forEach(function(change, idx) {
        var displayA = formatForDisplay(change.valueA);
        var displayB = formatForDisplay(change.valueB);
        html += '<div class="change-item report-change-item" data-change-index="' + idx + '">';
        html += '<div class="change-num">#' + (idx + 1) + '</div>';
        html += '<div class="change-content">';
        html += '<div class="change-pair">';
        html += '<div class="change-col change-col--a">';
        html += '<div class="change-col-label">A</div>';
        html += '<div class="change-col-text">' + escapeHtml(displayA) + '</div>';
        html += '</div>';
        html += '<div class="change-col change-col--b">';
        html += '<div class="change-col-label">B</div>';
        html += '<div class="change-col-text">' + escapeHtml(displayB) + '</div>';
        html += '</div>';
        html += '</div>';
        if (change.pageA || change.pageB) {
          html += '<div class="change-pages">Pages: ' + (change.pageA || '—') + ' → ' + (change.pageB || '—') + '</div>';
        }
        html += '</div></div>';
      });
      html += '</div>';
      
      html += '</section>';
    } else if (same) {
      html += '<section class="report-diff-section"><p class="report-same-msg">No text differences between the two documents.</p></section>';
    }

    return html;
  }

  function buildReportHtmlForExport() {
    var same = state.textA === state.textB;
    var nameA = escapeHtml(els.inputA.files?.[0]?.name || '—');
    var nameB = escapeHtml(els.inputB.files?.[0]?.name || '—');
    var html = '<header class="report-header">';
    html += '<h2 class="report-title">PDF Compare Report</h2>';
    html += '<p class="report-subtitle">Generated locally. In the app, each diff is shown only when hovering over a highlight.</p>';
    html += '</header>';
    html += '<section class="report-summary">';
    html += '<div class="report-summary-grid">';
    html += '<div class="report-card"><span class="report-card-label">Document A</span><span class="report-card-value">' + nameA + '</span></div>';
    html += '<div class="report-card"><span class="report-card-label">Document B</span><span class="report-card-value">' + nameB + '</span></div>';
    html += '<div class="report-card"><span class="report-card-label">Pages (A)</span><span class="report-card-value">' + state.numPagesA + '</span></div>';
    html += '<div class="report-card"><span class="report-card-label">Pages (B)</span><span class="report-card-value">' + state.numPagesB + '</span></div>';
    html += '</div>';
    html += '<div class="report-result ' + (same ? 'report-result-same' : 'report-result-diff') + '">';
    html += same ? '✓ Documents are identical' : '⊕ ' + state.changeList.length + ' difference(s) found';
    html += '</div></section>';
    if (!same && state.changeList.length) {
      html += '<section class="report-diff-section"><h3 class="report-section-title">All differences (for reference)</h3><div class="report-changes">';
      var diffNumber = 0;
      state.changeList.forEach(function (change) {
        var linesA = change.valueA ? change.valueA.split('\n') : [''];
        var linesB = change.valueB ? change.valueB.split('\n') : [''];
        var numRows = Math.max(linesA.length, linesB.length, 1);
        for (var r = 0; r < numRows; r++) {
          var lineA = linesA[r] !== undefined ? linesA[r] : '';
          var lineB = linesB[r] !== undefined ? linesB[r] : '';
          if (lineA === '' && lineB === '') continue;
          diffNumber++;
          var displayA = lineA === '' ? '—' : lineA;
          var displayB = lineB === '' ? '—' : lineB;
          html += '<div class="report-row-card"><div class="report-row-head"><span class="report-change-num">#' + diffNumber + '</span></div>';
          html += '<div class="report-row-body"><div class="report-row-col report-row-col--a"><span class="report-row-label">Document A</span><div class="report-row-value">' + escapeHtml(displayA) + '</div></div>';
          html += '<div class="report-row-col report-row-col--b"><span class="report-row-label">Document B</span><div class="report-row-value">' + escapeHtml(displayB) + '</div></div></div></div>';
        }
      });
      html += '</div></section>';
    }
    return html;
  }

  function runCompare() {
    const fileA = els.inputA.files?.[0];
    const fileB = els.inputB.files?.[0];
    if (!fileA || !fileB) return;
    els.compareBtn.disabled = true;
    els.compareBtn.textContent = 'Comparing…';

    Promise.all([loadPdf(fileA), loadPdf(fileB)]).then(function (results) {
      state.pdfA = results[0];
      state.pdfB = results[1];
      state.numPagesA = state.pdfA.numPages;
      state.numPagesB = state.pdfB.numPages;
      state.currentPageA = 1;
      state.currentPageB = 1;
      state.pageDataA = {};
      state.pageDataB = {};

      return Promise.all([
        extractTextFromPdf(state.pdfA, state.pageDataA),
        extractTextFromPdf(state.pdfB, state.pageDataB)
      ]);
    }).then(function (texts) {
      state.textA = texts[0];
      state.textB = texts[1];

      var pairs = getDiffPairs();
      buildChangeList(pairs);

      // If no change boxes were found but texts differ, try a fallback char-level grouping
      if ((!state.changeList || state.changeList.length === 0) && state.textA !== state.textB && DMP) {
        try {
          var dmp = new DMP();
          var diffs = dmp.diff_main(state.textA, state.textB);
          dmp.diff_cleanupSemantic(diffs);
          var fallbackPairs = [];
          for (var i = 0; i < diffs.length; i++) {
            var part = diffs[i];
            var type = part[0];
            var raw = part[1] || '';
            var t = raw.trim();
            if (type === -1) {
              var next = i + 1 < diffs.length ? diffs[i + 1] : null;
              if (next && next[0] === 1) {
                fallbackPairs.push({ valueA: t, valueB: (next[1] || '').trim(), rawA: raw, rawB: next[1] || '' });
                i++;
              } else {
                fallbackPairs.push({ valueA: t, valueB: '', rawA: raw, rawB: '' });
              }
            } else if (type === 1) {
              fallbackPairs.push({ valueA: '', valueB: t, rawA: '', rawB: raw });
            }
          }
          if (fallbackPairs.length) buildChangeList(fallbackPairs);
        } catch (e) {
          // ignore fallback errors; we still want the UI to render
        }
      }


      updateViewer();

      // Avoid dumping full diffs into the text-diff pane — prefer hover-only inspection.
      els.diffLeft.innerHTML = '<p class="diff-note">Hover highlighted regions in the viewer to inspect each difference.</p>';
      els.diffRight.innerHTML = '<p class="diff-note">Hover highlighted regions in the viewer to inspect each difference.</p>';

      // Build and show changes list
      var changesList = document.getElementById('changes-list');
      if (changesList) {
        changesList.innerHTML = buildChangesListHtml();
      }

      state.reportHtml = buildReportHtml();
      els.reportContent.innerHTML = state.reportHtml;

      els.exportReport.disabled = false;
    }).catch(function (err) {
      alert('Error: ' + (err?.message || String(err)));
    }).finally(function () {
      els.compareBtn.disabled = false;
      els.compareBtn.textContent = 'Compare';
    });
  }

  els.compareBtn.addEventListener('click', runCompare);

  els.prevA.addEventListener('click', function () {
    if (state.pdfA && state.currentPageA > 1) {
      state.currentPageA--;
      updateViewer();
    }
  });
  els.nextA.addEventListener('click', function () {
    if (state.pdfA && state.currentPageA < state.numPagesA) {
      state.currentPageA++;
      updateViewer();
    }
  });
  els.prevB.addEventListener('click', function () {
    if (state.pdfB && state.currentPageB > 1) {
      state.currentPageB--;
      updateViewer();
    }
  });
  els.nextB.addEventListener('click', function () {
    if (state.pdfB && state.currentPageB < state.numPagesB) {
      state.currentPageB++;
      updateViewer();
    }
  });

  function switchTab(tabId) {
    els.tabViewer.setAttribute('aria-selected', tabId === 'viewer' ? 'true' : 'false');
    els.tabDiff.setAttribute('aria-selected', tabId === 'diff' ? 'true' : 'false');
    els.tabChanges.setAttribute('aria-selected', tabId === 'changes' ? 'true' : 'false');
    els.tabReport.setAttribute('aria-selected', tabId === 'report' ? 'true' : 'false');
    if (tabId === 'report') {
      els.panelViewer.classList.remove('hidden');
      els.panelDiff.classList.add('hidden');
      els.panelChanges.classList.add('hidden');
      els.panelReport.classList.remove('hidden');
      if (els.panelsContainer) els.panelsContainer.classList.add('panels-split');
    } else {
      if (els.panelsContainer) els.panelsContainer.classList.remove('panels-split');
      els.panelViewer.classList.toggle('hidden', tabId !== 'viewer');
      els.panelDiff.classList.toggle('hidden', tabId !== 'diff');
      els.panelChanges.classList.toggle('hidden', tabId !== 'changes');
      els.panelReport.classList.toggle('hidden', tabId !== 'report');
    }
  }

  function goToPdfPage(doc, pageNum) {
    var p = Math.max(1, parseInt(pageNum, 10));
    if (doc === 'a' && state.pdfA) {
      state.currentPageA = Math.min(p, state.numPagesA);
      updateViewer();
      switchTab('viewer');
    } else if (doc === 'b' && state.pdfB) {
      state.currentPageB = Math.min(p, state.numPagesB);
      updateViewer();
      switchTab('viewer');
    }
  }

  els.tabViewer.addEventListener('click', function () { switchTab('viewer'); });
  els.tabDiff.addEventListener('click', function () { switchTab('diff'); });
  els.tabChanges.addEventListener('click', function () { switchTab('changes'); });
  els.tabReport.addEventListener('click', function () { switchTab('report'); });

  els.reportContent.addEventListener('click', function (e) {
    var link = e.target && e.target.closest && e.target.closest('.report-view-pdf-link');
    if (link) {
      e.preventDefault();
      goToPdfPage(link.getAttribute('data-doc'), link.getAttribute('data-page'));
    }
  });

  // Handle clicking on changes list items to navigate to them
  document.addEventListener('click', function (e) {
    var item = e.target && e.target.closest && e.target.closest('.change-item');
    if (item) {
      var idx = item.getAttribute('data-change-index');
      if (idx !== null) {
        var changeIdx = parseInt(idx, 10);
        state.selectedChangeIndex = changeIdx;
        
        // Update visual state: highlight selected item
        document.querySelectorAll('.change-item').forEach(function(el) {
          el.classList.remove('change-item--selected');
        });
        item.classList.add('change-item--selected');
        
        // Scroll item into view
        item.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        
        // Navigate to the change in the PDF
        var change = state.changeList[changeIdx];
        if (change) {
          switchTab('viewer');
          if (change.pageA && change.bboxA) {
            state.currentPageA = change.pageA;
            state.currentPageB = change.pageB || state.currentPageB;
          } else if (change.pageB && change.bboxB) {
            state.currentPageB = change.pageB;
            state.currentPageA = change.pageA || state.currentPageA;
          }
          updateViewer();
        }
      }
    }
  });

  document.addEventListener('mousemove', function (e) {
    var t = document.elementFromPoint(e.clientX, e.clientY);
    var hl = t && t.closest && t.closest('.diff-highlight');
    var overTooltip = t && t.closest && t.closest('#diff-tooltip');
    if (hl) {
      var idx = hl.getAttribute('data-change-index');
      if (idx !== null) {
        showDiffTooltip(parseInt(idx, 10), e);
      }
    } else if (overTooltip) {
      // keep tooltip visible while interacting with it
      var idx2 = overTooltip.getAttribute && overTooltip.getAttribute('data-change-index');
      if (idx2 !== null) state.tooltipChangeIndex = parseInt(idx2, 10);
    } else {
      // if tooltip is expanded, don't hide on mousemove
      if (els.diffTooltip && els.diffTooltip.getAttribute('data-expanded') === 'true') return;
      hideDiffTooltip();
    }
  });

  // Click on highlights to select them
  document.addEventListener('click', function (e) {
    var hl = e.target && e.target.closest && e.target.closest('.diff-highlight');
    if (hl) {
      var idx = hl.getAttribute('data-change-index');
      if (idx !== null) {
        var changeIdx = parseInt(idx, 10);
        state.selectedChangeIndex = changeIdx;
        
        // Update visual state on change list
        document.querySelectorAll('.change-item').forEach(function(el) {
          el.classList.remove('change-item--selected');
        });
        var changeItem = document.querySelector('.change-item[data-change-index="' + changeIdx + '"]');
        if (changeItem) {
          changeItem.classList.add('change-item--selected');
          changeItem.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        
        // Update highlight visuals
        updateHighlights();
      }
    }
  });

  // Allow clicking inside tooltip to expand to full view
  if (els.diffTooltip) {
    // enable pointer events only when shown to avoid interfering with hover detection
    els.diffTooltip.style.pointerEvents = 'none';
    els.diffTooltip.addEventListener('click', function (e) {
      e.stopPropagation();
      var idx = els.diffTooltip.getAttribute('data-change-index');
      if (!idx) return;
      var expanded = els.diffTooltip.getAttribute('data-expanded') === 'true';
      if (!expanded) {
        // show full content for this change
        var change = state.changeList[parseInt(idx, 10)];
        if (!change) return;
        
        // Format full text with proper spacing and punctuation
        function formatFullText(s) {
          if (!s) return '—';
          
          // Split by paragraph breaks to preserve structure
          var paragraphs = s.trim().split(/\n\n+/);
          
          var formatted = paragraphs.map(function(para) {
            var t = para.trim();
            if (!t) return '';
            // Within each paragraph: normalize line breaks and spaces
            t = t.replace(/\n/g, ' ');      // Line breaks to spaces
            t = t.replace(/\s+/g, ' ');     // Collapse multiple spaces
            // Fix spacing around punctuation
            t = t.replace(/\s+([.,;:!?])/g, '$1');    // No space before punctuation
            t = t.replace(/([.!?])\s*/g, '$1 ');      // Single space after sentence punctuation
            t = t.replace(/\s+([\)])/g, '$1');        // No space before closing paren
            t = t.replace(/([\(])\s+/g, '$1');        // No space after opening paren
            t = t.replace(/\(([^\s])/g, '( $1');      // Space after opening paren if needed
            t = t.replace(/([^\s])\)/g, '$1 )');      // Space before closing paren if needed
            return t;
          }).filter(Boolean).join('\n\n');
          
          return formatted;
        }
        
        var fullA = escapeHtml(formatFullText(change.valueA)) || '—';
        var fullB = escapeHtml(formatFullText(change.valueB)) || '—';
        var html = '<div class="diff-tooltip-title">Full change</div>';
        html += '<div class="diff-tooltip-row"><div class="diff-tooltip-label">Document A</div><div class="diff-tooltip-value diff-tooltip-value--a">' + fullA + '</div></div>';
        html += '<div class="diff-tooltip-row" style="margin-top:0.35rem;">';
        html += '<div class="diff-tooltip-label">Document B</div><div class="diff-tooltip-value diff-tooltip-value--b">' + fullB + '</div>';
        html += '</div>';
        html += '<div style="margin-top:0.5rem;text-align:right;"><a href="#" class="diff-tooltip-close">Close</a></div>';
        els.diffTooltip.innerHTML = html;
        setTooltipExpanded(true);
      }
    });
    // handle close link inside tooltip
    els.diffTooltip.addEventListener('click', function (e) {
      var a = e.target && e.target.closest && e.target.closest('.diff-tooltip-close');
      if (a) {
        e.preventDefault();
        setTooltipExpanded(false);
        hideDiffTooltip();
      }
    });
  }

  var reportExportStyles = '.report-export-body{font-family:"SF Pro Text",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;margin:0;padding:2rem;background:#0f1419;color:#e6edf3;line-height:1.6;max-width:920px;margin-left:auto;margin-right:auto;}' +
    '.report-header{margin-bottom:2rem;padding-bottom:1.5rem;border-bottom:1px solid #2d3a4d;}' +
    '.report-title{margin:0 0 0.35rem 0;font-size:1.5rem;font-weight:600;}' +
    '.report-subtitle{margin:0;font-size:0.875rem;color:#8b9eb5;}' +
    '.report-summary{margin-bottom:2rem;}' +
    '.report-summary-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:0.75rem;margin-bottom:1rem;}' +
    '.report-card{background:#1a2332;border:1px solid #2d3a4d;border-radius:8px;padding:1rem;}' +
    '.report-card-label{display:block;font-size:0.75rem;text-transform:uppercase;letter-spacing:0.04em;color:#8b9eb5;margin-bottom:0.25rem;}' +
    '.report-card-value{font-size:0.9375rem;font-weight:500;word-break:break-all;}' +
    '.report-result{padding:0.75rem 1rem;border-radius:8px;font-weight:500;font-size:0.9375rem;}' +
    '.report-result-same{background:rgba(126,231,135,0.15);color:#7ee787;border:1px solid rgba(126,231,135,0.35);}' +
    '.report-result-diff{background:rgba(88,166,255,0.15);color:#58a6ff;border:1px solid rgba(88,166,255,0.35);}' +
    '.report-diff-section{margin-top:1.5rem;}' +
    '.report-section-title{margin:0 0 0.25rem 0;font-size:1.15rem;font-weight:600;}' +
    '.report-section-desc{margin:0 0 1rem 0;font-size:0.875rem;color:#8b9eb5;}' +
    '.report-changes{display:flex;flex-direction:column;gap:0.75rem;}' +
    '.report-row-card{border-radius:10px;overflow:hidden;border:1px solid #2d3a4d;background:#1a2332;box-shadow:0 1px 3px rgba(0,0,0,0.15);}' +
    '.report-row-head{display:flex;align-items:center;gap:0.75rem;padding:0.5rem 1rem;background:#1a2332;border-bottom:1px solid #2d3a4d;flex-wrap:wrap;}' +
    '.report-change-num{font-size:0.7rem;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;color:#8b9eb5;}' +
    '.report-view-pdf-link{margin-left:auto;font-size:0.7rem;font-weight:500;color:#58a6ff;text-decoration:none;padding:0.2rem 0.5rem;border-radius:4px;border:1px solid #58a6ff;}' +
    '.report-row-body{display:grid;grid-template-columns:1fr 1fr;min-height:2.5rem;}' +
    '.report-row-col{padding:0.65rem 1rem;border-right:1px solid #2d3a4d;font-family:ui-monospace,Menlo,monospace;font-size:0.875rem;line-height:1.5;word-break:break-word;}' +
    '.report-row-col:last-child{border-right:none;}' +
    '.report-row-label{display:block;font-size:0.65rem;text-transform:uppercase;letter-spacing:0.06em;color:#8b9eb5;margin-bottom:0.25rem;}' +
    '.report-row-value{color:#e6edf3;}' +
    '.report-row-col--a .report-row-value{color:#f97583;}' +
    '.report-row-col--b .report-row-value{color:#7ee787;}' +
    '.report-same-msg{color:#8b9eb5;font-size:0.9375rem;}';

  els.exportReport.addEventListener('click', function () {
    const html = '<!DOCTYPE html><html><head><meta charset="UTF-8"><title>PDF Compare Report</title><style>' + reportExportStyles + '</style></head><body class="report-export-body">' + buildReportHtmlForExport() + '</body></html>';
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'pdf-compare-report.html';
    a.click();
    URL.revokeObjectURL(a.href);
  });
})();
