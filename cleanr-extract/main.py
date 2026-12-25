"""cleanr-extract — deterministic PDF → raw text for the cleanr pipeline.

Stage 1 of cleanr (see ../cleanr-contract.md). Takes PDF bytes and returns the
raw extracted text plus a small source manifest. It does NOT clean — the LLM
stage (cleanrProcess) removes furniture, rejoins hyphenation, and lifts the
reference apparatus. This service only gets text out of the binary.

Engine: pymupdf4llm fast path (born-digital PDFs — the common case for court
slip opinions), reusing noragsearch's `_run_fast` approach. Scanned-PDF OCR
(marker) is a documented future fallback that would add torch + model weights.
"""
import io
import os
import re
import tempfile
from collections import Counter, defaultdict

from flask import Flask, request, jsonify, make_response

import layout_model

# ---- lexical dehyphenation (A2.5) ----------------------------------------
# When a word is split across a line by a hyphen ("inter-\npretation"), the
# hyphen is usually a syllable break to DROP ("interpretation") but sometimes a
# genuine compound to KEEP ("findings-based", "late-breaking", "county-level").
# pymupdf's TEXT_DEHYPHENATE always drops — losing real compounds. We rejoin
# ourselves and decide per-join from the document's own vocabulary (built from
# words that are NOT line-broken, so it is free of both syllable fragments and
# bad solid-joins) plus a small set of productive compound-forming suffixes.
_DEHY_STRIP = ".,;:()[]{}“”‘’\"'?!"
_KEEP_SUFFIX = {
    "based", "wide", "related", "specific", "level", "driven", "free", "scale",
    "fold", "aware", "agnostic", "year", "years", "old", "derived", "induced",
    "dependent", "independent", "positive", "negative", "oriented", "grained",
    "shot", "modal", "resolution", "quality", "performing", "sized", "like",
    "type", "class", "stage", "phase", "ready", "friendly", "term", "wise",
    "enhanced", "guided", "weighted", "ranked", "breaking", "making", "impact",
}
# stems that take a hyphen before a Capitalized continuation (non-Hodgkin).
_HYPHEN_PREFIX = {
    "non", "anti", "pre", "post", "multi", "inter", "intra", "sub", "super",
    "semi", "self", "cross", "co", "re", "un", "pro", "quasi", "pseudo", "neo", "mid",
}

app = Flask(__name__)

# Cap upload size (PDFs over this should be split or use a storage-backed path).
MAX_BYTES = int(os.environ.get("CLEANR_MAX_BYTES", str(40 * 1024 * 1024)))  # 40 MB
app.config["MAX_CONTENT_LENGTH"] = MAX_BYTES

# CORS: the hosting origin plus localhost dev. "*" allowed via env for flexibility.
ALLOWED_ORIGINS = set(
    o.strip()
    for o in os.environ.get(
        "CLEANR_ALLOWED_ORIGINS",
        "https://your-project-id.web.app,https://your-project-id.firebaseapp.com,http://localhost:8778,http://localhost:8777",
    ).split(",")
    if o.strip()
)


def _cors_headers(resp, origin):
    allow = "*" if "*" in ALLOWED_ORIGINS else (origin if origin in ALLOWED_ORIGINS else "")
    if allow:
        resp.headers["Access-Control-Allow-Origin"] = allow
        resp.headers["Vary"] = "Origin"
    resp.headers["Access-Control-Allow-Methods"] = "POST, OPTIONS"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
    resp.headers["Access-Control-Max-Age"] = "3600"
    return resp


def _pdf_bytes_from_request():
    """Accept either a multipart 'file' field or a raw application/pdf body."""
    if "file" in request.files:
        return request.files["file"].read()
    data = request.get_data(cache=False)
    return data or b""


def _extract(pdf_bytes):
    import pymupdf  # type: ignore
    import pymupdf4llm  # type: ignore

    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=True) as tf:
        tf.write(pdf_bytes)
        tf.flush()
        text_md = pymupdf4llm.to_markdown(tf.name, write_images=False)
        doc = pymupdf.open(tf.name)
        try:
            page_count = len(doc)
        finally:
            doc.close()
    return text_md, page_count


# ---- A3: non-language region detection (figures / tables / images) ----
def _cluster_rects(rects, gap=8.0):
    """Greedy spatial clustering; returns [x0,y0,x1,y1,count] per cluster."""
    boxes = [[r[0], r[1], r[2], r[3], 1] for r in rects if r]
    changed = True
    while changed:
        changed = False
        out = []
        for b in boxes:
            placed = False
            for m in out:
                if (b[0] <= m[2] + gap and b[2] >= m[0] - gap and
                        b[1] <= m[3] + gap and b[3] >= m[1] - gap):
                    m[0] = min(m[0], b[0]); m[1] = min(m[1], b[1])
                    m[2] = max(m[2], b[2]); m[3] = max(m[3], b[3]); m[4] += b[4]
                    placed = True; changed = True; break
            if not placed:
                out.append(b[:])
        boxes = out
    return boxes


def _region_overlap(a, b):
    ix = max(0, min(a[3], b[3]) - max(a[1], b[1])) * max(0, min(a[2], b[2]) - max(a[0], b[0]))
    aa = (a[2]-a[0])*(a[3]-a[1]); bb = (b[2]-b[0])*(b[3]-b[1])
    return ix / min(aa, bb) if min(aa, bb) > 0 else 0


def _merge_regions(regions):
    prio = {"table": 3, "image": 2, "drawing": 1}
    out = []
    for r in sorted(regions, key=lambda r: -((r[3]-r[1])*(r[4]-r[2]))):
        merged = False
        for m in out:
            if _region_overlap(r[1:], m[1:]) > 0.5:
                m[1] = min(m[1], r[1]); m[2] = min(m[2], r[2]); m[3] = max(m[3], r[3]); m[4] = max(m[4], r[4])
                if prio[r[0]] > prio[m[0]]:
                    m[0] = r[0]
                merged = True; break
        if not merged:
            out.append(list(r))
    return out


def _page_nonlang(page, d):
    """Detect distinct non-language regions on a page. Primary signal: the
    DocLayNet layout model (layout_model.py) proposing table/figure rectangles
    — it catches borderless (e.g. booktabs) tables that ruled-grid and
    drawing-cluster geometry cannot. Raster image blocks from the PDF structure
    are always added (exact, cheap). When the model is unavailable, fall back
    to the original geometric signals (gridded tables + dense drawing
    clusters). Near-full-page regions are rejected in all cases.
    Returns (regions, caption_boxes, footnote_boxes) — caption boxes come from
    the model's Caption class (legends for regions); footnote boxes come from the
    model's Footnote class, geometrically gated to the lower half of the page (a
    footnote never sits in the top body) and to non-full-page height, so a
    mislabeled body block can't silently strip prose. Each footnote box is
    [x0,y0,x1,y1]."""
    W, H = page.rect.width, page.rect.height
    parea = W * H

    def not_fullpage(x0, y0, x1, y1):
        return not ((x1 - x0) > 0.88 * W and (y1 - y0) > 0.85 * H)

    regions, captions, footnotes = [], [], []
    for b in d["blocks"]:
        if b.get("type") == 1:
            x0, y0, x1, y1 = b["bbox"]
            if (x1-x0)*(y1-y0) > parea * 0.004 and not_fullpage(x0, y0, x1, y1):
                regions.append(["image", x0, y0, x1, y1])
    if layout_model.available():
        model_regions, captions, model_footnotes = layout_model.detect_page(page)
        for kind, x0, y0, x1, y1, conf in model_regions:
            if (x1-x0)*(y1-y0) > parea * 0.004 and not_fullpage(x0, y0, x1, y1):
                regions.append([kind, x0, y0, x1, y1])
        for x0, y0, x1, y1, conf in model_footnotes:
            # gate: center below the page midline + not a full-height block
            if (y0 + y1) / 2 > 0.5 * H and (y1 - y0) < 0.6 * H and not_fullpage(x0, y0, x1, y1):
                footnotes.append([x0, y0, x1, y1])
    else:
        try:
            for tb in page.find_tables().tables:
                if tb.row_count >= 2 and tb.col_count >= 2:
                    x0, y0, x1, y1 = tb.bbox
                    if (x1-x0)*(y1-y0) > parea*0.01 and not_fullpage(x0, y0, x1, y1):
                        regions.append(["table", x0, y0, x1, y1])
        except Exception:
            pass
        rects = [dr["rect"] for dr in page.get_drawings() if dr.get("rect")]
        rects = [r for r in rects if (r[2]-r[0]) > 2 and (r[3]-r[1]) > 2]
        for c in _cluster_rects(rects, gap=8):
            w, h, n = c[2]-c[0], c[3]-c[1], c[4]
            if n >= 25 and w > 80 and h > 60 and 0.015*parea < w*h < 0.65*parea and not_fullpage(c[0], c[1], c[2], c[3]):
                regions.append(["drawing", c[0], c[1], c[2], c[3]])
    return _merge_regions(regions), captions, footnotes


# ---- caption + referencing-sentence enrichment (for nonlang.pdf / stage 4) ---
_CAPTION_HEAD = re.compile(
    r"^\s*(?:extended\s+data\s+)?(table|tab\.?|figure|fig\.?|chart|scheme)\s*(\d+)", re.I)


def _attach_caption(page, region_bbox, caption_boxes, tp=None):
    """Pick the caption box vertically adjacent to a region (above or below,
    within 60pt, with x-overlap) and return its text. Falls back to scanning
    the text just below/above the region for a 'Table N'/'Fig. N' line. `tp` is
    the page's OCR TextPage when the page was OCR'd (else None = native text)."""
    rx0, ry0, rx1, ry1 = region_bbox
    best, best_gap = None, 60.0
    for c in caption_boxes:
        cx0, cy0, cx1, cy1 = c[:4]
        if min(rx1, cx1) - max(rx0, cx0) < 0.3 * min(rx1 - rx0, cx1 - cx0 or 1):
            continue
        gap = min(abs(cy0 - ry1), abs(ry0 - cy1))
        if gap < best_gap:
            best, best_gap = c, gap
    if best is not None:
        txt = re.sub(r"\s+", " ", page.get_text("text", clip=best[:4], textpage=tp)).strip()
        if txt:
            return txt
    # fallback: caption-pattern line in the 70pt band below (then above) the
    # region, then in the region's own top band (detectors often include the
    # caption inside a table's bbox)
    import pymupdf  # type: ignore
    bands = (pymupdf.Rect(rx0 - 10, ry1, rx1 + 10, min(page.rect.height, ry1 + 70)),
             pymupdf.Rect(rx0 - 10, max(0, ry0 - 70), rx1 + 10, ry0),
             pymupdf.Rect(rx0 - 10, ry0, rx1 + 10, min(ry1, ry0 + 60)))
    for bi, band in enumerate(bands):
        txt = re.sub(r"\s+", " ", page.get_text("text", clip=band, textpage=tp)).strip()
        if txt and _CAPTION_HEAD.match(txt):
            if bi == 2:
                # in-region band: the caption sits inside the table bbox — keep
                # only the first sentence so trailing cell text is not absorbed
                m = re.search(r"\.\s", txt)
                txt = txt[:m.end()].strip() if m else txt
            return txt[:600]
    return None


def _label_of(caption):
    """'Fig. 2 | Zero-shot…' -> ('figure', 2, 'Figure 2', False);
    'Extended Data Fig. 2 | …' -> ('figure', 2, 'Extended Data Figure 2', True);
    None if no label."""
    if not caption:
        return None
    m = _CAPTION_HEAD.match(caption)
    if not m:
        return None
    word = m.group(1).lower()
    kind = "table" if word.startswith("tab") else "figure"
    num = int(m.group(2))
    ext = bool(re.match(r"\s*extended\s+data\b", caption, re.I))
    disp = ("Table %d" % num) if kind == "table" else ("Figure %d" % num)
    if ext:
        disp = "Extended Data " + disp
    return kind, num, disp, ext


def _sentence_around(text, start, end):
    a = max(text.rfind(". ", 0, start), text.rfind("\n", 0, start))
    a = 0 if a < 0 else a + 1
    b = len(text)
    for m in (".  ", ". ", ".\n"):
        i = text.find(m, end)
        if 0 <= i and i + 1 < b:
            b = i + 1
    return re.sub(r"\s+", " ", text[a:b]).strip()


def _referencing_sentences(text, label, caption, exclude_ranges, cap=8):
    """Sentences in the spine that point at this region ('… (Table 1)',
    'Fig. 2b shows …') — the figure-analog of meta's citing sentences.
    Matches inside any nonlang region's own text or restating the caption are
    skipped."""
    kind, num, _, ext = label
    base = (r"tab(?:le|\.)\s*%d(?!\d)" % num) if kind == "table" else (r"fig(?:ure|s)?\.?\s*%d(?!\d)" % num)
    pat = re.compile((r"\bextended\s+data\s+" + base) if ext else (r"\b" + base), re.I)
    cap_head = re.sub(r"\s+", " ", (caption or ""))[:30]
    out = []
    for m in pat.finditer(text):
        if any(s <= m.start() < e for s, e in exclude_ranges):
            continue
        # a plain "Fig. N" label must not absorb "Extended Data Fig. N" mentions
        if not ext and re.search(r"extended\s+data\s*$", text[max(0, m.start() - 18):m.start()], re.I):
            continue
        sent = _sentence_around(text, m.start(), m.end())
        if not sent or (cap_head and cap_head in sent) or sent in out:
            continue
        out.append(sent)
        if len(out) >= cap:
            break
    return out


# ---- conditional OCR (A1.5) ----------------------------------------------
# Born-digital PDFs are the common case and are left untouched. A scanned page
# (image, no text layer) or a page whose font glyphs are unmapped ("(cid:N)"
# soup / U+FFFD) yields garbage from the text layer; those pages — and only
# those — are re-read with Tesseract via pymupdf's OCR textpage. If Tesseract is
# unavailable the helper returns None and extraction proceeds exactly as before.
_CID_RE = re.compile(r"\(cid:\d+\)")


def _needs_ocr(page, d):
    """True when a page's text layer is unusable: essentially empty while the
    page carries a raster image (a scan), or mostly garbled glyphs."""
    alnum = 0
    has_image = False
    for b in d.get("blocks", []):
        if b.get("type") == 1:
            has_image = True
            continue
        if b.get("type") != 0:
            continue
        for l in b["lines"]:
            for sp in l["spans"]:
                alnum += sum(c.isalnum() for c in sp["text"])
    if alnum < 16:
        return has_image  # near-blank over ink => scan; else nothing to read
    raw = page.get_text("text")
    bad = raw.count("\uFFFD") + sum(len(m) for m in _CID_RE.findall(raw))
    return bad > 32 and bad > 0.2 * max(1, len(raw))


def _tessdata_dir():
    """Locate the Tesseract tessdata directory (with eng.traineddata) across
    distros: the TESSDATA_PREFIX env, the versioned bookworm path, and the usual
    system/Homebrew locations. None when Tesseract data isn't installed."""
    import glob
    cands = [os.environ.get("TESSDATA_PREFIX")]
    cands += sorted(glob.glob("/usr/share/tesseract-ocr/*/tessdata"), reverse=True)
    cands += ["/usr/share/tessdata", "/usr/local/share/tessdata", "/opt/homebrew/share/tessdata"]
    for c in cands:
        if c and os.path.isdir(c) and os.path.exists(os.path.join(c, "eng.traineddata")):
            return c
    return None


def _ocr_textpage(page):
    """Build a Tesseract-backed TextPage for the whole page, or None if OCR is
    unavailable (no tesseract binary / tessdata). dpi=200 balances accuracy and
    speed; reused for every get_text() call on the page so offsets stay coherent."""
    td = _tessdata_dir()
    if td is None:
        return None
    try:
        return page.get_textpage_ocr(full=True, dpi=200, tessdata=td)
    except Exception:
        return None


def _extract_spine(pdf_bytes):
    """cleanr v2 coordinate spine: reading-order `text` plus a token index where
    every token carries its page + bbox + char offsets into `text`. Because the
    text is a verbatim reading-order concatenation, any verbatim substring of a
    cleaned output maps to a contiguous run of tokens — i.e. exact page+bbox
    traceability. See cleanr-v2-plan.md.
    """
    import pymupdf  # type: ignore

    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=True) as tf:
        tf.write(pdf_bytes)
        tf.flush()
        doc = pymupdf.open(tf.name)
        try:
            page_count = len(doc)
            # Hold one Page object per page for the whole extraction: an OCR
            # TextPage keeps a weak reference to the exact Page it was built from,
            # so the later get_text(textpage=…) calls must reuse that same object
            # (a fresh doc[pno] wrapper would invalidate the weakref).
            pages = [doc[i] for i in range(page_count)]

            # ---- PASS 1: geometry scan (body size, superscript anchors,
            #      furniture bands, nonlang regions) ----
            SUP_FLAG = 1  # span flags bit 0 = superscripted
            sizes = Counter()
            sup_cands = defaultdict(list)   # pno -> [(bbox, size, text)]
            band_lines = []                 # (pno, side, norm, bbox, line_size, is_rule)
            nonlang = []                    # [{page, kind, bbox}]
            footnote_bboxes = defaultdict(list)  # pno -> [bbox] (relocatable footnotes)
            page_textpages = {}             # pno -> OCR TextPage (only OCR'd pages)
            ocr_pages = []
            for pno in range(page_count):
                page = pages[pno]
                H = page.rect.height
                d = page.get_text("dict")
                if _needs_ocr(page, d):
                    tp = _ocr_textpage(page)
                    if tp is not None:
                        page_textpages[pno] = tp
                        d = page.get_text("dict", textpage=tp)
                        ocr_pages.append(pno)
                for b in d["blocks"]:
                    if b.get("type") != 0:  # skip image/other blocks for text
                        continue
                    for l in b["lines"]:
                        line_text = "".join(sp["text"] for sp in l["spans"])
                        ly = l["bbox"][1]
                        line_sz = 0.0
                        for sp in l["spans"]:
                            t = sp["text"].strip()
                            if not t:
                                continue
                            sz = round(sp["size"], 1)
                            sizes[sz] += len(t)
                            line_sz = max(line_sz, sz)
                            if (sp["flags"] & SUP_FLAG) and re.fullmatch(r"[\d,–—\-]+", t):
                                sup_cands[pno].append((tuple(sp["bbox"]), sz, t))
                        stripped = line_text.strip()
                        norm = re.sub(r"\d+", "#", stripped)
                        if norm:
                            # Running heads/footers sit in generous slip-opinion
                            # margins (~14% down), in a smaller font than body; a
                            # decorative rule is all punctuation. Collect candidates;
                            # decide furniture after body size + cross-page repeats.
                            side = "t" if ly < H * 0.20 else ("b" if ly > H * 0.86 else None)
                            if side:
                                is_rule = bool(re.fullmatch(r"[\W_]+", stripped))
                                band_lines.append((pno, side, norm, tuple(l["bbox"]), line_sz, is_rule))
                # non-language regions (figures / tables / images), A3 detector;
                # caption attached immediately (the page object is in scope here)
                page_regions, page_captions, page_footnotes = _page_nonlang(page, d)
                for kind, x0, y0, x1, y1 in page_regions:
                    cap = _attach_caption(page, (x0, y0, x1, y1), page_captions, page_textpages.get(pno))
                    nonlang.append({"page": pno, "kind": kind,
                                    "bbox": [round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1)],
                                    "caption": cap})
                for x0, y0, x1, y1 in page_footnotes:
                    footnote_bboxes[pno].append((x0, y0, x1, y1))

            body_size = sizes.most_common(1)[0][0] if sizes else 0.0
            anchor_spans = {p: [(bb, tx) for (bb, sz, tx) in c if sz < body_size * 0.9]
                            for p, c in sup_cands.items()}
            # furniture = repeating header/footer patterns (smaller-than-body text
            # near the margins) + standalone decorative rules. The cross-page
            # repeat requirement protects footnotes (also small, but never repeat).
            thresh = max(2, int(page_count * 0.30))
            band_pages = defaultdict(set)
            for (pno, side, norm, bbox, lsz, is_rule) in band_lines:
                if lsz < body_size * 0.95:
                    band_pages[(side, norm)].add(pno)
            furniture_pats = {k for k, ps in band_pages.items() if len(ps) >= thresh}
            # Header-zone expansion (TOP band only): once a page is known to carry a
            # repeating top header (e.g. the page number, which repeats everywhere),
            # every small-font line in that top band is header furniture too — this
            # catches section labels that recur on too few pages to clear the
            # threshold ("Per Curiam", a case name on alternating pages). Restricted
            # to the top band so bottom-of-page footnotes are never swept up.
            top_header_pages = {pno for (pno, side, norm, bbox, lsz, is_rule) in band_lines
                                if side == "t" and lsz < body_size * 0.95 and (side, norm) in furniture_pats}
            furniture_bboxes = defaultdict(list)
            for (pno, side, norm, bbox, lsz, is_rule) in band_lines:
                small = lsz < body_size * 0.95
                if is_rule:
                    furniture_bboxes[pno].append(bbox)
                elif small and ((side, norm) in furniture_pats or (side == "t" and pno in top_header_pages)):
                    furniture_bboxes[pno].append(bbox)

            def _center_in(cx, cy, bb):
                return bb[0] - 0.6 <= cx <= bb[2] + 0.6 and bb[1] - 0.6 <= cy <= bb[3] + 0.6

            # ---- PASS 1.5: lexical-dehyphenation vocabulary ----
            # Pre-scan raw (un-dehyphenated) words per page; build a CLEAN vocab
            # from tokens that are not themselves a line-break fragment (the stem
            # ending in "-" or the continuation right after it are excluded), so
            # it holds genuine whole words + genuine hyphenated compounds only.
            page_words = []
            vocab_word = set(); vocab_hyph = set()
            for pno in range(page_count):
                ws = pages[pno].get_text("words", textpage=page_textpages.get(pno))  # (x0,y0,x1,y1, word, block, line, word_no)
                ws.sort(key=lambda w: (w[5], w[6], w[7]))
                page_words.append(ws)
                skip = set()
                for i in range(len(ws) - 1):
                    wt = ws[i][4]
                    if wt.endswith("-") and len(wt) > 1 and wt[-2].isalpha():
                        skip.add(i); skip.add(i + 1)
                for i, w in enumerate(ws):
                    if i in skip:
                        continue
                    x = w[4].strip(_DEHY_STRIP).lower()
                    if not x or any(not (c.isalpha() or c == "-") for c in x):
                        continue
                    if "-" in x[1:-1] and not x.endswith("-"):
                        vocab_hyph.add(x)
                    elif x.isalpha():
                        vocab_word.add(x)

            def _dehyph_keep(stem, sufraw):
                """True -> keep the hyphen (compound); False -> drop it (syllable)."""
                suf = sufraw.strip(_DEHY_STRIP).lower(); st = stem.lower()
                if (st + "-" + suf) in vocab_hyph:
                    return True
                if (st + suf) in vocab_word:
                    return False
                if suf in _KEEP_SUFFIX:
                    return True
                if st in vocab_word and suf in vocab_word and len(st) >= 4 and len(suf) >= 4:
                    return True
                return False

            # ---- PASS 2: build body text from words (reading order + offsets),
            #      stripping anchors + furniture into sidecars ----
            tokens = []; parts = []; pos = 0
            anchors = []; furniture = []; footnotes_raw = []
            for pno in range(page_count):
                page = pages[pno]
                # Rejoin end-of-line hyphenated fragments ourselves (replacing
                # pymupdf's always-drop TEXT_DEHYPHENATE) so true compounds keep
                # their hyphen. The joined token inherits the STEM's bbox (a single
                # line) to avoid a two-line-tall box.
                raw = page_words[pno]
                words = []
                wi = 0
                while wi < len(raw):
                    w = raw[wi]; t = w[4]
                    if (t.endswith("-") and len(t) > 1 and t[-2].isalpha() and wi + 1 < len(raw)
                            and raw[wi + 1][5] == w[5]):
                        nxt = raw[wi + 1]; nt = nxt[4]; stem = t[:-1]
                        joined = None
                        if nt[:1].isalpha() and nt[:1].islower():
                            joined = (stem + "-" + nt) if _dehyph_keep(stem, nt) else (stem + nt)
                        elif nt[:1].isalpha() and stem.lower() in _HYPHEN_PREFIX:
                            joined = stem + "-" + nt  # non-Hodgkin, anti-CRISPR
                        if joined is not None:
                            words.append((w[0], w[1], w[2], w[3], joined, w[5], w[6], w[7]))
                            wi += 2
                            continue
                    words.append(w); wi += 1
                asp = anchor_spans.get(pno, [])
                fbx = furniture_bboxes.get(pno, [])
                ftbx = footnote_bboxes.get(pno, [])
                prev_block = prev_line = None
                for (x0, y0, x1, y1, w, bno, lno, wno) in words:
                    t = w.strip()
                    if not t:
                        continue
                    cx = (x0 + x1) / 2.0; cy = (y0 + y1) / 2.0
                    bb = [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)]
                    if any(_center_in(cx, cy, f) for f in fbx):
                        furniture.append({"page": pno, "bbox": bb, "text": t})
                        continue
                    # Footnote tokens: lifted out of the main reading flow (they
                    # otherwise interleave at each page bottom and break sentences)
                    # into a relocatable sidecar, grouped per detected box.
                    fn_j = next((j for j, f in enumerate(ftbx) if _center_in(cx, cy, f)), -1)
                    if fn_j >= 0:
                        footnotes_raw.append({"page": pno, "box": (pno, fn_j), "bbox": bb, "text": t})
                        continue
                    # Superscript anchors are glued to the word they follow
                    # ("scans1,2", "reports7-12.") — the marker may sit before
                    # trailing punctuation. Gate on geometry (an anchor span lies
                    # within this word's box), then excise the marker substring,
                    # keeping any prefix + trailing punctuation as body.
                    # Match on the anchor span's horizontal CENTER (its bbox can
                    # run a hair wider than the word glyph box, so strict edge
                    # containment near-misses real markers); the rfind guard below
                    # additionally requires the marker text to occur in the word.
                    anchor_hit = None
                    for (abb, atext) in asp:
                        acx = (abb[0] + abb[2]) / 2
                        if x0 - 1.5 <= acx <= x1 + 1.5 and not (abb[3] < y0 - 1 or abb[1] > y1 + 1):
                            idx = t.rfind(atext)
                            if idx >= 0:
                                anchor_hit = (abb, atext, idx); break
                    if anchor_hit:
                        abb, atext, idx = anchor_hit
                        body_t = t[:idx] + t[idx + len(atext):]
                        if not body_t:
                            # whole token was the marker (e.g. footnote-row number)
                            anchors.append({"page": pno, "bbox": bb, "text": atext, "pos": pos})
                            continue
                        t = body_t  # marker recorded after the prefix token is emitted
                    # Deterministic block-paragraphing: a pymupdf text block is a
                    # paragraph, so intra-block line wraps become spaces (flowing
                    # prose) and block boundaries become blank lines. This fixes the
                    # "random newlines" without an LLM readout and preserves the
                    # verbatim-substring property (only separators change).
                    if prev_block is None:
                        sep = ""
                    elif bno != prev_block:
                        sep = "\n\n"
                    else:
                        sep = " "
                    if sep:
                        parts.append(sep); pos += len(sep)
                    start = pos
                    parts.append(t); pos += len(t)
                    tokens.append({
                        "i": len(tokens), "text": t, "page": pno,
                        "bbox": bb, "start": start, "end": pos,
                    })
                    prev_block, prev_line = bno, lno
                    if anchor_hit:
                        anchors.append({
                            "page": pno,
                            "bbox": [round(c, 2) for c in anchor_hit[0]],
                            "text": anchor_hit[1], "pos": pos,
                        })
                parts.append("\n\n"); pos += 2

            # one record per detected footnote box (merged bbox + joined text)
            fn_boxes = {}
            for ft in footnotes_raw:
                g = fn_boxes.setdefault(ft["box"], {"page": ft["page"], "bbox": list(ft["bbox"]), "words": []})
                g["words"].append(ft["text"])
                bb = ft["bbox"]
                g["bbox"][0] = min(g["bbox"][0], bb[0]); g["bbox"][1] = min(g["bbox"][1], bb[1])
                g["bbox"][2] = max(g["bbox"][2], bb[2]); g["bbox"][3] = max(g["bbox"][3], bb[3])
            # walk boxes in document order — page, then top-to-bottom within a page
            # (the model returns boxes unordered). A footnote OPENS with a marker:
            # a symbol (*,†,‡,§,¶) or a small integer (1-99 — a 3+-digit lead is a
            # reporter citation like "559 U. S.", not a marker), possibly glued to
            # the first word ("1While", "*Briefs"). A box with no leading marker is
            # a CONTINUATION of the previous footnote (footnotes run across page
            # bottoms) and is appended to it rather than opening a new entry.
            FN_MARKER = re.compile(r"^(\d{1,2}|[*†‡§¶])(?=[A-Za-z“”\"'(\[]|\s)\s*(.*)$", re.S)
            footnotes = []
            for g in sorted(fn_boxes.values(), key=lambda b: (b["page"], b["bbox"][1])):
                text = re.sub(r"\s+", " ", " ".join(g["words"])).strip()
                if not text:
                    continue
                m = FN_MARKER.match(text)
                if m:
                    footnotes.append({"page": g["page"], "bbox": [round(c, 1) for c in g["bbox"]],
                                      "marker": m.group(1), "text": m.group(2).strip()})
                elif footnotes:
                    footnotes[-1]["text"] = (footnotes[-1]["text"] + " " + text).strip()
                else:
                    footnotes.append({"page": g["page"], "bbox": [round(c, 1) for c in g["bbox"]],
                                      "marker": None, "text": text})

            # link annotations (hrefs) — the real URLs live here, NOT in the text
            # stream. Attach each to the spine tokens under its rectangle so the
            # anchor text gets its digital locator.
            links = []
            _lt_by_page = {}
            for tk in tokens:
                _lt_by_page.setdefault(tk["page"], []).append(tk)
            for pno in range(page_count):
                for lk in pages[pno].get_links():
                    uri = lk.get("uri")
                    r = lk.get("from")
                    if not uri or r is None:
                        continue
                    toks = [tk for tk in _lt_by_page.get(pno, [])
                            if not (tk["bbox"][2] < r.x0 or tk["bbox"][0] > r.x1 or tk["bbox"][3] < r.y0 or tk["bbox"][1] > r.y1)]
                    if not toks:
                        continue
                    s = min(tk["start"] for tk in toks); e = max(tk["end"] for tk in toks)
                    links.append({"uri": uri, "page": pno,
                                  "bbox": [round(r.x0, 1), round(r.y0, 1), round(r.x1, 1), round(r.y1, 1)],
                                  "start": s, "end": e, "text": "".join(t["text"] for t in toks)})
        finally:
            doc.close()

    # nonlang: assign ids + a reading-order anchor (spine offset of the text that
    # follows the region on its page) so `main` can place a marker where the
    # figure/table sits in reading order.
    by_page = {}
    for tk in tokens:
        by_page.setdefault(tk["page"], []).append(tk)
    full_text = "".join(parts)
    # char-ranges of each region's own text (token-center containment) — used to
    # keep a region's internal text out of its referencing sentences
    region_ranges = []
    for r in nonlang:
        x0, y0, x1, y1 = r["bbox"]
        run, prev_end = None, None
        for tk in by_page.get(r["page"], []):
            cx = (tk["bbox"][0] + tk["bbox"][2]) / 2
            cy = (tk["bbox"][1] + tk["bbox"][3]) / 2
            if not (x0 <= cx <= x1 and y0 <= cy <= y1):
                continue
            if run is not None and tk["start"] <= prev_end + 1:
                run = (run[0], tk["end"])
            else:
                if run:
                    region_ranges.append(run)
                run = (tk["start"], tk["end"])
            prev_end = tk["end"]
        if run:
            region_ranges.append(run)
    for i, r in enumerate(nonlang):
        r["id"] = "nl{}".format(i + 1)
        cand = [tk for tk in by_page.get(r["page"], []) if tk["bbox"][1] >= r["bbox"][3] - 1]
        if cand:
            r["anchorPos"] = min(cand, key=lambda tk: tk["bbox"][1])["start"]
        else:
            prev = [tk for tk in by_page.get(r["page"], []) if tk["bbox"][3] <= r["bbox"][1] + 1]
            r["anchorPos"] = (max(prev, key=lambda tk: tk["bbox"][3])["end"] if prev else None)
        # label ("Table 1") from the caption + the sentences that point at it —
        # the context the stage-4 describing model needs alongside the image.
        label = _label_of(r.get("caption"))
        r["label"] = label[2] if label else None
        r["citedBy"] = _referencing_sentences(full_text, label, r.get("caption"), region_ranges) if label else []

    layout = {
        "bodySize": body_size,
        "anchors": anchors,
        "furniture": furniture,
        "nonlang": nonlang,
        "footnotes": footnotes,
        "nonlangDetector": "doclaynet-yolov10m" if layout_model.available() else "geometric",
        "ocrPages": ocr_pages,
        "links": links,
    }
    return "".join(parts), tokens, page_count, layout


def _build_nonlang_pdf(pdf_bytes, dpi=144):
    """Render each non-language region to its own page -> a nonlang.pdf, plus an
    index mapping nonlang-page -> source page/bbox/kind. Region order matches the
    ids assigned in _extract_spine (nl1, nl2, ... in page order)."""
    import pymupdf  # type: ignore
    # Regions + captions + referencing sentences come from the SAME extraction
    # as /spine (ids and order match by construction). Each output page is the
    # region image followed by its legend and the sentences that point at it —
    # everything a stage-4 multimodal model needs to describe the region for a
    # reader who cannot see it.
    _, _, _, layout = _extract_spine(pdf_bytes)
    regions = layout.get("nonlang", [])
    index = []
    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=True) as tf:
        tf.write(pdf_bytes); tf.flush()
        src = pymupdf.open(tf.name)
        out = pymupdf.open()
        try:
            for r in regions:
                page = src[r["page"]]
                x0, y0, x1, y1 = r["bbox"]
                pix = page.get_pixmap(clip=pymupdf.Rect(x0, y0, x1, y1), dpi=dpi)
                if not pix.width or not pix.height:
                    continue
                scale = dpi / 72.0
                fs, lh, pad = 9 * scale, 9 * scale * 1.35, 12 * scale
                pw = max(pix.width, int(400 * scale))
                head = "%s · %s · source p.%d" % (r["id"], r.get("label") or r["kind"], r["page"] + 1)
                blocks = [head]
                if r.get("caption"):
                    blocks.append(r["caption"])
                if r.get("citedBy"):
                    blocks.append("Referenced by:")
                    blocks += ["• " + s for s in r["citedBy"]]
                cpl = max(20, int((pw - 2 * pad) / (fs * 0.5)))  # chars per line est.
                nlines = sum(max(1, -(-len(b) // cpl)) for b in blocks) + len(blocks)
                th = nlines * lh + 2 * pad
                np_ = out.new_page(width=pw, height=pix.height + th)
                np_.insert_image(pymupdf.Rect((pw - pix.width) / 2, 0, (pw + pix.width) / 2, pix.height),
                                 stream=pix.tobytes("jpeg", jpg_quality=72))  # JPEG keeps nonlang.pdf small
                np_.insert_textbox(pymupdf.Rect(pad, pix.height + pad, pw - pad, pix.height + th),
                                   "\n\n".join(blocks[:2]) + ("\n\n" + "\n".join(blocks[2:]) if len(blocks) > 2 else ""),
                                   fontsize=fs, fontname="helv", color=(0.1, 0.1, 0.1))
                index.append({"id": r["id"], "nonlangPage": len(index),
                              "srcPage": r["page"], "kind": r["kind"],
                              "label": r.get("label"), "caption": r.get("caption"),
                              "citedBy": r.get("citedBy", []),
                              "bbox": [round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1)]})
            data = out.tobytes() if out.page_count else b""
        finally:
            src.close(); out.close()
    return data, index


def _region_images(pdf_bytes, maxside=1024, jpg_quality=80):
    """Stage-4 input: one RAW render per nonlang region (no burned-in text —
    caption/citedBy travel as prompt text), ~maxside px on the long side, plus
    the enriched index fields. Region ids/order match /spine by construction."""
    import pymupdf  # type: ignore
    import base64
    _, _, _, layout = _extract_spine(pdf_bytes)
    out = []
    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=True) as tf:
        tf.write(pdf_bytes); tf.flush()
        src = pymupdf.open(tf.name)
        try:
            for r in layout.get("nonlang", []):
                page = src[r["page"]]
                x0, y0, x1, y1 = r["bbox"]
                zoom = min(4.0, maxside / max(1.0, x1 - x0, y1 - y0))
                pix = page.get_pixmap(clip=pymupdf.Rect(x0, y0, x1, y1), matrix=pymupdf.Matrix(zoom, zoom))
                if not pix.width or not pix.height:
                    continue
                out.append({"id": r["id"], "kind": r["kind"], "srcPage": r["page"],
                            "label": r.get("label"), "caption": r.get("caption"),
                            "citedBy": r.get("citedBy", []), "bbox": r["bbox"],
                            "jpegBase64": base64.b64encode(pix.tobytes("jpeg", jpg_quality=jpg_quality)).decode("ascii")})
        finally:
            src.close()
    return out


@app.route("/", methods=["GET"])
def health():
    return jsonify({"service": "cleanr-extract", "engine": "pymupdf4llm", "ok": True})


@app.route("/extract", methods=["POST", "OPTIONS"])
def extract():
    origin = request.headers.get("Origin", "")
    if request.method == "OPTIONS":
        return _cors_headers(make_response("", 204), origin)

    try:
        pdf_bytes = _pdf_bytes_from_request()
        if not pdf_bytes:
            return _cors_headers(jsonify({"error": "No PDF bytes received (send multipart 'file' or a raw application/pdf body)."}), origin), 400
        if pdf_bytes[:5] != b"%PDF-":
            return _cors_headers(jsonify({"error": "Input does not look like a PDF (missing %PDF- header)."}), origin), 400

        text_md, page_count = _extract(pdf_bytes)
        body = {
            "raw": text_md,
            "source": {
                "kind": "pdf",
                "engine": "pymupdf4llm",
                "pages": page_count,
                "byteCount": len(pdf_bytes),
                "rawCharCount": len(text_md),
            },
        }
        return _cors_headers(jsonify(body), origin)
    except Exception as e:  # noqa: BLE001
        app.logger.exception("extract failed")
        return _cors_headers(jsonify({"error": "Extraction failed", "detail": str(e)}), origin), 500


@app.route("/spine", methods=["POST", "OPTIONS"])
def spine():
    """cleanr v2: return the reading-order text + token coordinate spine."""
    origin = request.headers.get("Origin", "")
    if request.method == "OPTIONS":
        return _cors_headers(make_response("", 204), origin)

    try:
        pdf_bytes = _pdf_bytes_from_request()
        if not pdf_bytes:
            return _cors_headers(jsonify({"error": "No PDF bytes received (send multipart 'file' or a raw application/pdf body)."}), origin), 400
        if pdf_bytes[:5] != b"%PDF-":
            return _cors_headers(jsonify({"error": "Input does not look like a PDF (missing %PDF- header)."}), origin), 400

        text, tokens, page_count, layout = _extract_spine(pdf_bytes)
        body = {
            "text": text,
            "tokens": tokens,
            "layout": layout,
            "source": {
                "kind": "pdf",
                "engine": "pymupdf",
                "pages": page_count,
                "byteCount": len(pdf_bytes),
                "rawCharCount": len(text),
                "tokenCount": len(tokens),
                "bodySize": layout.get("bodySize"),
                "anchorCount": len(layout.get("anchors", [])),
                "furnitureCount": len(layout.get("furniture", [])),
                "nonlangCount": len(layout.get("nonlang", [])),
                "footnoteCount": len(layout.get("footnotes", [])),
                "ocrPageCount": len(layout.get("ocrPages", [])),
            },
        }
        return _cors_headers(jsonify(body), origin)
    except Exception as e:  # noqa: BLE001
        app.logger.exception("spine failed")
        return _cors_headers(jsonify({"error": "Spine extraction failed", "detail": str(e)}), origin), 500


@app.route("/nonlang", methods=["POST", "OPTIONS"])
def nonlang():
    """cleanr v3: render the non-language regions to a nonlang.pdf (one region per
    page). Returns the PDF base64 + the page->source index. `?format=pdf` streams
    the raw application/pdf instead."""
    origin = request.headers.get("Origin", "")
    if request.method == "OPTIONS":
        return _cors_headers(make_response("", 204), origin)
    try:
        pdf_bytes = _pdf_bytes_from_request()
        if not pdf_bytes or pdf_bytes[:5] != b"%PDF-":
            return _cors_headers(jsonify({"error": "Send a PDF (multipart 'file' or raw application/pdf body)."}), origin), 400
        if request.args.get("format") == "images":
            items = _region_images(pdf_bytes)
            return _cors_headers(jsonify({"regions": items, "count": len(items)}), origin)
        data, index = _build_nonlang_pdf(pdf_bytes)
        if request.args.get("format") == "pdf":
            resp = make_response(data)
            resp.headers["Content-Type"] = "application/pdf"
            resp.headers["Content-Disposition"] = "inline; filename=nonlang.pdf"
            return _cors_headers(resp, origin)
        import base64
        return _cors_headers(jsonify({"pdfBase64": base64.b64encode(data).decode("ascii"), "index": index, "count": len(index)}), origin)
    except Exception as e:  # noqa: BLE001
        app.logger.exception("nonlang failed")
        return _cors_headers(jsonify({"error": "nonlang render failed", "detail": str(e)}), origin), 500


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    app.run(host="0.0.0.0", port=port)
