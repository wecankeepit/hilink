# cleanr-extract — lightweight PDF→text service (no torch/marker; layout
# detection runs on onnxruntime CPU).
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

# Tesseract — used ONLY for the conditional OCR fallback (scanned / garbled
# text-layer pages). Born-digital PDFs never invoke it. tessdata lives under
# /usr/share/tesseract-ocr/5/tessdata on bookworm; pymupdf reads TESSDATA_PREFIX.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/*
ENV TESSDATA_PREFIX=/usr/share/tesseract-ocr/5/tessdata

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# DocLayNet layout model (YOLOv10m, AGPL-3.0 weights, ~61MB) — nonlang
# table/figure detection. Cached as an image layer; rebuilt only when the URL
# changes. See layout_model.py for the eval that selected it.
ADD https://huggingface.co/Oblix/yolov10m-doclaynet_ONNX_document-layout-analysis/resolve/main/onnx/model.onnx /app/models/yolov10m-doclaynet.onnx

COPY main.py layout_model.py ./

# Cloud Run sets $PORT (default 8080). One worker, a few threads; PDF extraction
# is CPU-bound and short for born-digital docs. Generous timeout for big PDFs.
ENV PORT=8080
CMD exec gunicorn --bind :$PORT --workers 1 --threads 4 --timeout 300 main:app
