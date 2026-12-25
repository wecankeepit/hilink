"""ONNX document-layout detector for non-language regions (tables/figures).

Model: YOLOv10m trained on DocLayNet (80k human-annotated pages across
scientific, financial, legal, patent and manual sources) — chosen 2026-06-12
over DocLayout-YOLO after an eval on the cleanr corpus: equal gate performance
(RadEval borderless Tables 1-3 detected; zero false positives on the Merlin
title/abstract page and on a prose-only SCOTUS slip opinion) at 4.3x the speed
(~115 ms/page CPU). AGPL-3.0 weights (repo is OSS). The model only PROPOSES
rectangles; all downstream filters (size, full-page, merge) and the verbatim
spine machinery are unchanged.

NMS-free end-to-end ONNX: input [1,3,640,640], output [1,300,6] =
(x0,y0,x1,y1,conf,cls) in letterboxed pixel space.
"""
import os
import threading

import numpy as np

MODEL_PATH = os.environ.get("LAYOUT_MODEL_PATH", os.path.join(os.path.dirname(__file__), "models", "yolov10m-doclaynet.onnx"))
IMGSZ = 640
CONF = float(os.environ.get("LAYOUT_CONF", "0.35"))
# DocLayNet class ids in this model's training order (alphabetical).
NAMES = ["Caption", "Footnote", "Formula", "List-item", "Page-footer", "Page-header",
         "Picture", "Section-header", "Table", "Text", "Title"]
# DocLayNet class -> cleanr nonlang kind. Only these become nonlang regions.
KIND = {"Table": "table", "Picture": "image"}
# Caption boxes are returned separately: they are LANGUAGE (stay in main) but
# get associated with their region to give the stage-4 describing model (and
# nonlang.pdf pages) the legend text.
CAPTION = "Caption"
# Footnote boxes are returned separately: their token-runs are lifted out of the
# main reading flow (they otherwise break the narrative mid-page) into a
# relocatable sidecar. The caller applies a geometric guard before trusting them.
FOOTNOTE = "Footnote"

_lock = threading.Lock()
_session = None
_failed = False


def _cpu_quota():
    """Real CPU allotment for this container. os.cpu_count() reports the HOST's
    cores on Cloud Run, not the --cpu limit, so naively threading to it
    oversubscribes a 2-vCPU instance and slows inference. Read the cgroup quota
    (v2 then v1), falling back to the host count."""
    try:
        with open("/sys/fs/cgroup/cpu.max") as f:  # cgroup v2
            quota, period = f.read().split()
            if quota != "max":
                return max(1, round(int(quota) / int(period)))
    except Exception:
        pass
    try:  # cgroup v1
        quota = int(open("/sys/fs/cgroup/cpu/cpu.cfs_quota_us").read())
        period = int(open("/sys/fs/cgroup/cpu/cpu.cfs_period_us").read())
        if quota > 0:
            return max(1, round(quota / period))
    except Exception:
        pass
    return max(1, os.cpu_count() or 1)


def _get_session():
    global _session, _failed
    if _session is not None or _failed:
        return _session
    with _lock:
        if _session is None and not _failed:
            try:
                import onnxruntime as ort
                # Layout inference is the per-page latency floor. Let ORT fully
                # optimize the graph and use every vCPU the container is given
                # (Cloud Run throttles a 1-vCPU instance hard; a 2-vCPU instance
                # roughly halves the ~1 s/page cost). inter_op=1 keeps the single
                # NMS-free model on one stream; intra_op fans the op kernels out.
                so = ort.SessionOptions()
                so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                so.intra_op_num_threads = int(os.environ.get("LAYOUT_THREADS") or _cpu_quota())
                so.inter_op_num_threads = 1
                _session = ort.InferenceSession(MODEL_PATH, sess_options=so, providers=["CPUExecutionProvider"])
            except Exception:
                _failed = True  # model unavailable -> caller falls back to geometry
    return _session


def available():
    return _get_session() is not None


def detect_page(page):
    """Run layout detection on a pymupdf page. Returns (regions, captions, footnotes):
    regions   = [(kind, x0, y0, x1, y1, conf)] for Table/Picture
    captions  = [(x0, y0, x1, y1, conf)] for Caption boxes
    footnotes = [(x0, y0, x1, y1, conf)] for Footnote boxes
    in PDF coordinates."""
    sess = _get_session()
    if sess is None:
        return [], [], []
    import pymupdf
    W, H = page.rect.width, page.rect.height
    if W <= 0 or H <= 0:
        return [], [], []
    zoom = IMGSZ / max(W, H)
    pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), colorspace=pymupdf.csRGB, alpha=False)
    img = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3)
    # centered letterbox into IMGSZ x IMGSZ, gray pad (matches eval preprocessing)
    canvas = np.full((IMGSZ, IMGSZ, 3), 114, dtype=np.uint8)
    py, px = (IMGSZ - pix.height) // 2, (IMGSZ - pix.width) // 2
    canvas[py:py + pix.height, px:px + pix.width] = img
    x = canvas.astype(np.float32).transpose(2, 0, 1)[None] / 255.0
    preds = sess.run(None, {"images": x})[0].reshape(-1, 6)
    regions, captions, footnotes = [], [], []
    for x0, y0, x1, y1, conf, cls in preds:
        if conf < CONF:
            continue
        name = NAMES[int(cls)] if 0 <= int(cls) < len(NAMES) else None
        box = (float(max(0.0, (x0 - px) / zoom)), float(max(0.0, (y0 - py) / zoom)),
               float(min(W, (x1 - px) / zoom)), float(min(H, (y1 - py) / zoom)))
        if name in KIND:
            regions.append((KIND[name],) + box + (float(conf),))
        elif name == CAPTION:
            captions.append(box + (float(conf),))
        elif name == FOOTNOTE:
            footnotes.append(box + (float(conf),))
    return regions, captions, footnotes
