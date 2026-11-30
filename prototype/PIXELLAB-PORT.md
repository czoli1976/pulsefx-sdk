# Prototype on the PixelLab port (fx-sdk branch `pixellab-port`, fx-video)
Run: `python3 serve.py 8735` with `FX_SDK_ROOT` = the fx-sdk checkout on branch `pixellab-port` (default /workspace/fx-sdk-main; needs fx-video/pkg built or copied, see fx-sdk fx-video/README.md).
Open `http://localhost:8735/prototype/` in Chrome/Edge with WebGPU. COOP/COEP on every response.
Models: PixelLab's entries; `url` ones come from `weights/` via /fx-video/models/, the rest from Hugging Face; cached in Cache API `pixel-lab-models`.
Old (pre-PixelLab) page kept as index.before-pixellab.html and js.before-pixellab/.
