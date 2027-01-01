OpenResearchStudio — Brand, Logo, Animation & Video Kit
=========================================================

Permanent archive of all logo assets, brand tokens, procedural animation sources,
editable HyperFrames video compositions, shared media assets, and final rendered
1920x1080 @ 30fps videos (100% sanitized synthetic demo footage).

Contents
--------
1. logo-and-brand/
   - favicon.svg             Canonical vector logo SVG (scales cleanly to any resolution)
   - logo.svg                Vector logo SVG copy used by the HyperFrames videos
   - BrandLogo.tsx           React logo component (animated/styled variants)
   - brand-logo.css          Logo animations & styles
   - index.css               Full brand color tokens (Light, Graphite Dark, Slate Dark)

2. animations-source/
   - inkParticleEngine.ts    3D particle morph engine (WebGL / Canvas)
   - specimenShapes.ts       All 16 scientific 3D specimen shape generators
   - SpecimenObservatory.tsx React wrapper for the Specimen Observatory
   - OscilloscopePulse.tsx   Living top-bar oscilloscope animation component
   - KnowledgeGraphCanvas.tsx Interactive Obsidian-style Knowledge Graph canvas

3. videos/
   - openresearchstudio_demo_promo.mp4          Promotional Demo (44.0s, 1920x1080 @ 30fps, stereo AAC)
   - openresearchstudio_demo_promo_preview.png  3x3 storyboard contact sheet
   - openresearchstudio_setup_guide.mp4         Setup Walkthrough (42.0s, 1920x1080 @ 30fps, stereo AAC)
   - openresearchstudio_setup_guide_preview.png 3x3 storyboard contact sheet
   Note: the .mp4 files are not stored in git because of their size. Re-render them
   from hyperframes-projects/ (see below). The preview PNGs are tracked.

4. hyperframes-projects/
   - ors-demo-promo/         Editable HyperFrames project (index.html, compositions/, assets/)
   - ors-setup-guide/        Editable HyperFrames project (index.html, compositions/, assets/)
   (Excludes regenerable .hyperframes/ cache and qa_frames/ folders.)

5. shared-assets/
   - audio/                  Normalized Freesound BGM & SFX MP3 files
   - fonts/                  Bundled Schibsted Grotesk & JetBrains Mono .woff2 fonts
   - screens/                12 sanitized 1920x1080 UI screenshots (no personal hostnames/data)
   - seed_and_capture.py     Script to regenerate synthetic demo UI screenshots

Third-party audio, font and GSAP credits are in CREDITS.md.

Re-rendering or Scaling Up (e.g. 1080p / 4K)
--------------------------------------------
From either folder under hyperframes-projects/:
  npx hyperframes render --quality high --output output.mp4
Edit the CSS/HTML/logo SVG inside compositions/ to customize scenes or export at
higher resolutions without losing quality (the logo and graphics are vector/HTML).
