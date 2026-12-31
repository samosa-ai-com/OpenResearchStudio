---
name: geospatial-and-environmental-data-hygiene
description: Data QA/QC workflow for geospatial, satellite remote sensing, climate reanalysis, hydrology, and field ecology covering CRS/datum alignment, spatial-temporal autocorrelation, cloud masking, and CF metadata.
domain: earth-climate-and-environment
phase: data_discovery
rigidity: rigid
---

# Geospatial & Environmental Data Hygiene

Run this audit before modeling satellite imagery, GIS layers, sensor networks, climate grids, or ecological field surveys.

## 1. Coordinate Reference Systems and Grid Alignment
- Verify and standardize CRS/EPSG codes, vertical datums, time zones (`UTC`), and calendar conventions (e.g., `360_day`, `noleap` vs. Gregorian) across every raster, vector, and station file.
- Document resampling methods (bilinear/conservative for continuous fluxes vs. nearest-neighbor for categorical land-cover classes) and never interpolate fluxes non-conservatively.
- Check CF-convention units, fill values, scaling/offset attributes, cloud/shadow/snow quality masks, and instrument relocation or sensor-replacement discontinuities in station records.

## 2. Spatial and Temporal Leakage Prevention
- Never evaluate spatial or forecasting models with random k-fold splits: use **spatial block CV, leave-one-region/station-out, and forward temporal splits** to respect Tobler's autocorrelation.
- Record data versions, licensing, spatial/temporal resolution, and missingness patterns in `protocol/dataset_verification.md`.
