---
name: earth-environment-manuscript-standards
description: AGU/Nature Climate/ES&T standards covering FAIR data/software statements, explicit map projections and scale bars, colorblind-safe diverging colormaps, uncertainty ensembles, and policy-relevant framing.
domain: earth-climate-and-environment
phase: drafting
rigidity: hybrid
---

# Earth, Climate & Environment Manuscript Standards

Follow these conventions when drafting manuscripts for Nature Climate Change, GRL, ES&T, Global Change Biology, or Remote Sensing of Environment.

## 1. Maps, Projections, and Visual Integrity
- Include projection name (prefer equal-area projections when comparing spatial magnitudes), north arrow/graticules, scale bar for regional maps, exact units, and stippling/hatching indicating statistical robustness or multi-model agreement.
- Use perceptually uniform sequential (`viridis`, `cividis`, `Batlow`) and diverging (`RdBu_r`, `PuOr`, `Vik`) colormaps centered cleanly at zero for anomalies — never rainbow/`jet`.

## 2. AGU FAIR Data, Code & Context
- Cite **exact datasets with DOIs and version tags** in References (not just URLs in prose) and provide an **Open Research / Availability Statement** pointing to NetCDF/Zarr/GeoJSON artifacts and processing scripts.
- State spatial/temporal bounds, forcing scenarios (e.g., `CMIP6 SSP2-4.5`), emission boundaries, and clear separation between observed evidence, model projections, and policy implications.
