# CMYK-Gen

Free, open-source, self-hosted web application that converts any standard image (`JPG`, `PNG`, `WEBP`, `GIF`, `BMP`, `TIFF`, `AVIF`, `HEIC`) into a slicer-agnostic, multi-color **CMYK `.3mf`** 3D print file.

![CMYK-Gen 3D preview showing Spoolman auto-matched CMYKW filaments, dimensions, layer controls, and interactive 3D model](docs/screenshots/cmyk-gen-preview.jpg)

## Features

- **Universal Image Upload:** Drag-and-drop or browse any common image format; RGBA transparency automatically composites over your chosen base color.
- **Spoolman Integration & Standard Presets:**
  - Connect to your **Spoolman** instance (server-side proxy) to read your real filament inventory and auto-match the best distinct CMYK+W/K set via CIE Lab color similarity.
  - Built-in presets for **Bambu Lab PLA Basic CMYK**, **Sunlu PLA+ / Meta CMYK**, **Polymaker PolyLite PLA CMYK**, and **eSUN PLA+ CMYK**.
- **Interactive Resizing (X, Y, Z):** Drag any corner or edge handle directly on the 2D preview canvas, or enter exact millimeter (`mm`) or percentage (`%`) values with optional X/Y aspect locking.
- **2D Split & 3D Layer-Stack Preview:** Compare Original vs. simulated ambient-lit CMYK print with a live split slider, then orbit the Three.js 3D preview and scrub layers with the Z-slice slider.
- **Configurable Layer & Base Stack:** Layer height defaults to `0.08 mm`, base thickness snaps cleanly to integer multiples of layer height, and base color can match any active filament (merged into 1 slot), any Spoolman spool, or a custom hex color.
- **Slicer-Agnostic 3MF Export:** Pure **3MF Core Spec 1.2.3** archive with standard `<basematerials>` and watertight multi-component meshes — works in Bambu Studio, OrcaSlicer, PrusaSlicer, Cura, and SuperSlicer.

## Quick Start with Docker

```bash
docker compose up -d --build
```

Open **http://localhost:8080**. To pre-configure Spoolman, uncomment `SPOOLMAN_URL` in `docker-compose.yml` or set it inside the **Settings** modal.

## Local Development

Run both the FastAPI backend (`:8080`, hot reload) and the Vite frontend (`:5173`, hot reload) with a single command:

```bash
./dev.sh
```

Open **http://localhost:5173** (`Ctrl+C` stops both servers cleanly).

Or run them manually in separate terminals:

### Backend (Python 3.12+)
```bash
python3 -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements.txt
backend/.venv/bin/uvicorn backend.app.main:app --reload --port 8080
```

### Frontend (Node 18+)
```bash
cd frontend
npm install
npm run dev
```

### Tests
```bash
backend/.venv/bin/pytest -v
cd frontend && npm test -- --run && npm run build
```
