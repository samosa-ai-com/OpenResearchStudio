import json
import os
import shutil
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

DATA_DIR = Path("/tmp/ors-video-demo")
OUT = Path(__file__).resolve().parent / "screens"
REPO = Path(__file__).resolve().parents[2]
PORT = 8799
BASE = f"http://127.0.0.1:{PORT}"

shutil.rmtree(DATA_DIR, ignore_errors=True)
DATA_DIR.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)

env = {
    **os.environ,
    "ORS_DATA_DIR": str(DATA_DIR),
    "ORS_VAULT_BACKEND": "encrypted_file",
    "ORS_TELEMETRY": "0",
}

proc = subprocess.Popen(
    [str(REPO / ".venv/bin/ors"), "serve", "--host", "127.0.0.1", "--port", str(PORT), "--no-auth"],
    env=env,
    stdout=subprocess.DEVNULL,
    stderr=subprocess.PIPE,
)

def req(method, path, body=None, content_type="application/json"):
    data = None
    headers = {}
    if body is not None:
        if content_type == "application/json":
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        else:
            data = body
            headers["Content-Type"] = content_type
    r = urllib.request.Request(f"{BASE}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=15) as resp:
            raw = resp.read()
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        msg = e.read().decode("utf-8", errors="ignore")[:300]
        print(f"WARN HTTP {e.code} {method} {path}: {msg}")
        return e.code, {}

try:
    for _ in range(60):
        try:
            with urllib.request.urlopen(f"{BASE}/healthz", timeout=1) as r:
                if r.status == 200:
                    break
        except Exception:
            time.sleep(0.25)
    else:
        err = proc.stderr.read().decode("utf-8", errors="ignore") if proc.stderr else ""
        raise RuntimeError(f"Demo server did not start: {err[:500]}")

    print("[seed] Server healthy on", BASE)
    req("POST", "/api/v1/studio/telemetry/consent", {
        "terms_accepted": True,
        "telemetry_enabled": False,
        "surface": "first_run",
    })
    req("PATCH", "/api/v1/studio/preferences", {
        "enabled_domain_packs": [
            "biomedical-engineering",
            "computer-science-ai",
            "mathematics",
            "earth-climate-and-environment",
        ],
        "default_domain_pack": "biomedical-engineering",
        "fields_onboarding_completed": True,
    })

    # Seed 4 synthetic projects
    projects = [
        {
            "name": "Uncertainty-Calibrated ECG Arrhythmia Detection",
            "slug": "ecg-calibration-study",
            "brief": "Patient-grouped 5-fold cross-validation comparing temperature scaling and isotonic calibration across 12-lead ECG classifiers (synthetic demo study).",
            "domain_pack": "biomedical-engineering",
            "privacy_tier": "restricted_phi",
            "autonomy_mode": "supervised",
        },
        {
            "name": "Algebraic Ramsey Bounds & Lean 4 Verification",
            "slug": "ramsey-lean-verification",
            "brief": "Constructive finite-field lower bounds for multicolor Ramsey numbers with machine-checked certificates formalized in Lean 4.",
            "domain_pack": "mathematics",
            "privacy_tier": "public",
            "autonomy_mode": "delegated_gates",
        },
        {
            "name": "Wearable IMU Gait Asymmetry in Post-Op Rehab",
            "slug": "imu-gait-asymmetry",
            "brief": "Rolling pilot QC and longitudinal stride-symmetry monitoring using bilateral ankle inertial sensors in outpatient rehabilitation.",
            "domain_pack": "biomedical-engineering",
            "privacy_tier": "deidentified",
            "autonomy_mode": "supervised",
        },
        {
            "name": "Downscaling Urban Heat Islands from Satellite Imagery",
            "slug": "urban-heat-downscaling",
            "brief": "Super-resolution thermal remote sensing combining Sentinel-2 reflectance and ERA5 reanalysis across 24 temperate metropolitan areas.",
            "domain_pack": "earth-climate-and-environment",
            "privacy_tier": "public",
            "autonomy_mode": "supervised",
        },
    ]
    for p in projects:
        req("POST", "/api/v1/studio/projects", p)
    req("POST", "/api/v1/studio/projects/ecg-calibration-study/pin", {"pinned": True})
    req("POST", "/api/v1/studio/projects/ramsey-lean-verification/pin", {"pinned": True})

    # Reuse the sanitized synthetic calibration chart PNG already in docs/images (or generate clean SVG->PNG)
    # Build a crisp clean synthetic figure PNG directly inside ecg-calibration-study workspace
    _, plist = req("GET", "/api/v1/studio/projects")
    ecg = next((x for x in plist.get("projects", []) if x["slug"] == "ecg-calibration-study"), {})
    ws = Path(ecg.get("workspace_path") or (DATA_DIR / "projects" / "ecg-calibration-study"))
    print("[seed] ECG workspace:", ws)

    (ws / "notes").mkdir(parents=True, exist_ok=True)
    (ws / "protocol").mkdir(parents=True, exist_ok=True)
    (ws / "results").mkdir(parents=True, exist_ok=True)
    (ws / "figures").mkdir(parents=True, exist_ok=True)
    (ws / "manuscript").mkdir(parents=True, exist_ok=True)
    (ws / "briefs").mkdir(parents=True, exist_ok=True)

    (ws / "notes" / "00_brief.md").write_text(
        "# Uncertainty-Calibrated ECG Arrhythmia Detection\n\n"
        "Synthetic demonstration project illustrating HIPAA `restricted_phi` guardrails, patient-grouped 5-fold CV, and HMAC Gate 1–5 verification.\n\n"
        "## Primary Findings\n"
        "- Temperature scaling cuts ECE from `0.094` to `0.024` (−74.5%).\n"
        "- Primary AUROC: `0.934` [95% CI: `0.912`, `0.953`].\n"
        "- Linked figure: `figures/fig1_calibration_reliability.png`.\n"
        "- Protocol specification: `protocol/preregistration.md`.\n",
        encoding="utf-8",
    )
    (ws / "protocol" / "preregistration.md").write_text(
        "# Preregistered Analysis Protocol\n\n"
        "- Split strategy: Patient-grouped 5-fold `StratifiedGroupKFold` (`n=412` synthetic subjects).\n"
        "- Cloud egress: **Blocked** (`restricted_phi` local-only firewall active).\n"
        "- Raw data write-lock: **Enabled** (AI agents cannot modify `data/`).\n",
        encoding="utf-8",
    )
    (ws / "results" / "ablation_summary.md").write_text(
        "# Calibration Ablation Summary\n\n"
        "| Method | ECE ↓ | Brier ↓ | AUROC ↑ |\n"
        "|---|---|---|---|\n"
        "| Logistic Baseline | 0.068 | 0.124 | 0.861 |\n"
        "| ResNet-1D (Raw) | 0.094 | 0.118 | 0.902 |\n"
        "| Isotonic Scaling | 0.041 | 0.097 | 0.926 |\n"
        "| Temperature Scaling | **0.024** | **0.088** | **0.934** |\n",
        encoding="utf-8",
    )
    (ws / "briefs" / "gate3_analysis_brief.html").write_text(
        "<!doctype html><html><body style='font-family:sans-serif;padding:18px;background:#0f172a;color:#f8fafc;'>"
        "<h2 style='margin:0 0 8px;'>Gate 3 Analysis Brief — Temperature Scaling Locked</h2>"
        "<p style='color:#94a3b8;margin:0 0 14px;'>Patient-grouped 5-fold CV (n=412 synthetic subjects) · Zero leakage flags.</p>"
        "<div style='display:grid;grid-template-columns:repeat(3,1fr);gap:12px;'>"
        "<div style='background:#1e293b;padding:12px;border-radius:8px;'><div style='font-size:11px;color:#94a3b8;'>ECE REDUCTION</div><div style='font-size:22px;font-weight:700;color:#34d399;'>−74.5%</div></div>"
        "<div style='background:#1e293b;padding:12px;border-radius:8px;'><div style='font-size:11px;color:#94a3b8;'>PRIMARY AUROC</div><div style='font-size:22px;font-weight:700;color:#38bdf8;'>0.934</div></div>"
        "<div style='background:#1e293b;padding:12px;border-radius:8px;'><div style='font-size:11px;color:#94a3b8;'>BRIER SCORE</div><div style='font-size:22px;font-weight:700;'>0.088</div></div>"
        "</div></body></html>",
        encoding="utf-8",
    )

    # Render a crisp clean publication-grade calibration plot PNG via Python/matplotlib or node? Try matplotlib else CairoSVG/Playwright later
    chart_svg = """<svg xmlns="http://www.w3.org/2000/svg" width="960" height="460" viewBox="0 0 960 460">
      <rect width="960" height="460" rx="14" fill="#ffffff"/>
      <text x="480" y="38" text-anchor="middle" font-family="sans-serif" font-size="18" font-weight="700" fill="#0f172a">Figure 1 — Patient-Grouped 5-Fold CV Calibration &amp; Discrimination (Synthetic Demo)</text>
      <!-- Panel A -->
      <text x="245" y="72" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="700" fill="#334155">A. Reliability Calibration Diagram</text>
      <rect x="75" y="90" width="340" height="300" fill="#f8fafc" stroke="#cbd5e1"/>
      <line x1="75" y1="390" x2="415" y2="90" stroke="#94a3b8" stroke-dasharray="6 5" stroke-width="2"/>
      <polyline points="75,382 145,326 215,258 285,198 355,152 415,108" fill="none" stroke="#ea580c" stroke-width="3"/>
      <polyline points="75,386 145,322 215,246 285,180 355,126 415,96" fill="none" stroke="#0284c7" stroke-width="3"/>
      <polyline points="75,388 145,328 215,264 285,204 355,146 415,94" fill="none" stroke="#059669" stroke-width="3.5"/>
      <circle cx="215" cy="264" r="5" fill="#059669"/>
      <circle cx="285" cy="204" r="5" fill="#059669"/>
      <circle cx="355" cy="146" r="5" fill="#059669"/>
      <text x="245" y="424" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#475569">Predicted Probability (Arrhythmia Risk)</text>
      <rect x="92" y="106" width="165" height="68" rx="6" fill="#ffffff" stroke="#e2e8f0"/>
      <line x1="104" y1="124" x2="128" y2="124" stroke="#ea580c" stroke-width="3"/><text x="136" y="128" font-family="sans-serif" font-size="11" fill="#334155">ResNet-1D Raw (0.094)</text>
      <line x1="104" y1="143" x2="128" y2="143" stroke="#0284c7" stroke-width="3"/><text x="136" y="147" font-family="sans-serif" font-size="11" fill="#334155">Isotonic (0.041)</text>
      <line x1="104" y1="162" x2="128" y2="162" stroke="#059669" stroke-width="3.5"/><text x="136" y="166" font-family="sans-serif" font-size="11" fill="#334155">Temp Scaling (0.024)</text>
      <!-- Panel B -->
      <text x="710" y="72" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="700" fill="#334155">B. Calibration Error (ECE) vs. AUROC</text>
      <rect x="520" y="90" width="380" height="300" fill="#f8fafc" stroke="#cbd5e1"/>
      <rect x="556" y="232" width="30" height="158" fill="#f59e0b" rx="3"/><text x="571" y="224" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#0f172a">0.068</text>
      <rect x="590" y="178" width="30" height="212" fill="#0284c7" rx="3"/><text x="605" y="170" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#0f172a">0.861</text>
      <rect x="646" y="170" width="30" height="220" fill="#f59e0b" rx="3"/><text x="661" y="162" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#0f172a">0.094</text>
      <rect x="680" y="148" width="30" height="242" fill="#0284c7" rx="3"/><text x="695" y="140" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#0f172a">0.902</text>
      <rect x="736" y="294" width="30" height="96" fill="#f59e0b" rx="3"/><text x="751" y="286" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#0f172a">0.041</text>
      <rect x="770" y="132" width="30" height="258" fill="#0284c7" rx="3"/><text x="785" y="124" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#0f172a">0.926</text>
      <rect x="826" y="334" width="30" height="56" fill="#059669" rx="3"/><text x="841" y="326" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="700" fill="#059669">0.024</text>
      <rect x="860" y="122" width="30" height="268" fill="#0284c7" rx="3"/><text x="875" y="114" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="700" fill="#0f172a">0.934</text>
      <text x="588" y="410" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#475569">Logistic</text>
      <text x="678" y="410" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#475569">ResNet-1D</text>
      <text x="768" y="410" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#475569">Isotonic</text>
      <text x="858" y="410" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="700" fill="#0f172a">Temp Scaled</text>
    </svg>"""
    chart_svg_path = DATA_DIR / "fig1_tmp.svg"
    chart_svg_path.write_text(chart_svg, encoding="utf-8")

    # Seed papers across 2017..2026 for Literature Constellation Map
    sample_papers = [
        ("On Calibration of Modern Neural Networks", ["Guo C.", "Pleiss G."], 2017, "core-cited", "10.5555/3305381.3305518"),
        ("Cardiologist-Level Arrhythmia Detection", ["Rajpurkar P."], 2018, "background", "10.1038/s41591-018-0268-3"),
        ("PTB-XL Large Publicly Available ECG Dataset", ["Wagner P."], 2020, "protocol-advisory", "10.1038/s41597-020-0495-6"),
        ("Verified Calibration Under Distribution Shift", ["Ovadia Y."], 2019, "core-cited", "10.48550/arXiv.1906.02530"),
        ("Conformal Prediction for Clinical ECG Triage", ["Romano Y."], 2021, "core-cited", "10.1016/j.jbi.2021.103842"),
        ("Subject-Level Data Leakage in Medical AI", ["Kapoor S."], 2022, "background", "10.1016/j.patter.2023.100804"),
        ("TRIPOD+AI Reporting Guideline for Clinical ML", ["Collins G."], 2024, "protocol-advisory", "10.1136/bmj-2023-078378"),
        ("Reliable Uncertainty in 12-Lead Deep ECG", ["Ribeiro A."], 2023, "background", "10.1038/s41467-023-39100-1"),
        ("Foundation Models for Biosignal Calibration", ["McKeen S."], 2025, "core-cited", "10.48550/arXiv.2501.00012"),
        ("Prospective Multi-Site Arrhythmia Calibration", ["Chen L."], 2026, "core-cited", "10.1038/s41591-026-00099-1"),
    ]
    for title, authors, year, purpose, doi in sample_papers:
        req("POST", "/api/v1/studio/projects/ecg-calibration-study/papers", {
            "title": title,
            "authors": authors,
            "year": year,
            "purpose": purpose,
            "doi": doi,
            "fetch_pdf": False,
        })

    # Seed gates: approve Gate 1 & Gate 2, leave Gate 3 pending for Needs Review showcase
    req("POST", "/api/v1/studio/projects/ecg-calibration-study/gates/gate_1_direction/decide", {
        "decision": "approved", "reviewer": "human", "note": "Clinical scope and TRIPOD+AI framing locked."
    })
    req("POST", "/api/v1/studio/projects/ecg-calibration-study/gates/gate_2_data_prereg/decide", {
        "decision": "approved", "reviewer": "human", "note": "Patient-grouped 5-fold CV and HIPAA firewall verified."
    })

    # Register synthetic restricted-phi dataset
    req("POST", "/api/v1/studio/datasets/link", {
        "name": "ecg-cohort-synthetic-hipaa",
        "privacy_tier": "restricted-phi",
        "local_path": str(ws / "notes" / "00_brief.md"),
        "project_slug": "ecg-calibration-study",
        "description": "Synthetic clinical ECG manifest (HIPAA restricted-phi local-only lock demo).",
    })

    # Capture 12 real 1920x1080 screenshots via Node Playwright (and render fig1 SVG -> PNG first!)
    node_script = f"""
import {{ chromium }} from "{REPO}/web/node_modules/@playwright/test/index.mjs";
import fs from "node:fs";

const BASE = "{BASE}";
const OUT = "{OUT}";
const browser = await chromium.launch();

// Render crisp synthetic chart SVG -> PNG into workspace
const chartCtx = await browser.newContext({{ viewport: {{ width: 960, height: 460 }}, deviceScaleFactor: 2 }});
const chartPage = await chartCtx.newPage();
await chartPage.setContent(`<html><body style="margin:0;padding:0;background:#fff;">${{fs.readFileSync("{chart_svg_path}", "utf8")}}</body></html>`);
await chartPage.screenshot({{ path: "{ws}/figures/fig1_calibration_reliability.png" }});
await chartCtx.close();

// Post anchored comments onto the figure now that it exists
const postComment = async (body) => {{
  await fetch(`${{BASE}}/api/v1/studio/projects/ecg-calibration-study/comments`, {{
    method: "POST",
    headers: {{ "Content-Type": "application/json" }},
    body: JSON.stringify(body),
  }});
}};
await postComment({{
  file_path: "figures/fig1_calibration_reliability.png",
  author: "human",
  category: "note",
  body: "Include patient-grouped CV split size (n=412) in Panel B caption before Gate 3 lock.",
  anchor_kind: "image_xy",
  anchor: {{ x_pct: 74, y_pct: 31 }},
}});
await postComment({{
  file_path: "figures/fig1_calibration_reliability.png",
  author: "human",
  category: "suggestion",
  body: "Add 95% subject-level bootstrap confidence band to the temperature-scaled curve.",
  anchor_kind: "image_xy",
  anchor: {{ x_pct: 33.5, y_pct: 43 }},
}});

// Helper to capture clean viewport screenshot in dark or light mode
const ctx = await browser.newContext({{ viewport: {{ width: 1920, height: 1080 }} }});
const page = await ctx.newPage();
await page.addInitScript(() => {{
  window.localStorage.setItem("ors-theme", "dark");
  window.localStorage.setItem("ors.howItWorksDismissed.v1", "1");
}});

// 01 Projects Dark
await page.goto(`${{BASE}}/`, {{ waitUntil: "domcontentloaded" }});
await page.waitForSelector("[data-testid=specimen-observatory]", {{ timeout: 15000 }});
await page.waitForTimeout(1000);
await page.screenshot({{ path: `${{OUT}}/01_projects_dark.png`, fullPage: false }});

// 02 Projects Light
const lightCtx = await browser.newContext({{ viewport: {{ width: 1920, height: 1080 }} }});
const lightPage = await lightCtx.newPage();
await lightPage.addInitScript(() => {{
  window.localStorage.setItem("ors-theme", "light");
  window.localStorage.setItem("ors.howItWorksDismissed.v1", "1");
}});
await lightPage.goto(`${{BASE}}/`, {{ waitUntil: "domcontentloaded" }});
await lightPage.waitForSelector("[data-testid=specimen-observatory]", {{ timeout: 15000 }});
await lightPage.waitForTimeout(900);
await lightPage.screenshot({{ path: `${{OUT}}/02_projects_light.png`, fullPage: false }});
await lightCtx.close();

// 03 Pipeline & Gates Dark
await page.goto(`${{BASE}}/projects/ecg-calibration-study/pipeline`, {{ waitUntil: "domcontentloaded" }});
await page.waitForTimeout(1200);
await page.screenshot({{ path: `${{OUT}}/03_pipeline_gates_dark.png`, fullPage: false }});

// 04 Files & Anchored Comments Dark
await page.goto(`${{BASE}}/projects/ecg-calibration-study/files?path=figures%2Ffig1_calibration_reliability.png`, {{ waitUntil: "domcontentloaded" }});
await page.waitForTimeout(1400);
const commentsToggle = page.locator("button[aria-label*='comment' i], button[title*='comment' i]").first();
if (await commentsToggle.count() > 0) {{
  await commentsToggle.click().catch(() => {{}});
  await page.waitForTimeout(500);
}}
await page.screenshot({{ path: `${{OUT}}/04_files_comments_dark.png`, fullPage: false }});

// 05 Project Knowledge Graph Dark
await page.goto(`${{BASE}}/projects/ecg-calibration-study/files?view=graph`, {{ waitUntil: "domcontentloaded" }});
await page.waitForSelector("[data-testid=project-knowledge-graph]", {{ timeout: 15000 }});
await page.waitForTimeout(1600);
await page.screenshot({{ path: `${{OUT}}/05_knowledge_graph_dark.png`, fullPage: false }});

// 06 Literature Constellation Map Dark
await page.goto(`${{BASE}}/projects/ecg-calibration-study/literature`, {{ waitUntil: "domcontentloaded" }});
await page.waitForTimeout(1000);
const mapBtn = page.getByRole("button", {{ name: /^Map$/i }});
if (await mapBtn.count() > 0) {{
  await mapBtn.first().click();
  await page.waitForTimeout(900);
}}
await page.screenshot({{ path: `${{OUT}}/06_literature_map_dark.png`, fullPage: false }});

// 07 Data Organizer / HIPAA restricted_phi Dark
await page.goto(`${{BASE}}/data`, {{ waitUntil: "domcontentloaded" }});
await page.waitForTimeout(1000);
await page.screenshot({{ path: `${{OUT}}/07_privacy_hipaa_dark.png`, fullPage: false }});

// 08 Settings -> Privacy & Telemetry Dark
await page.goto(`${{BASE}}/settings?tab=privacy`, {{ waitUntil: "domcontentloaded" }});
await page.waitForTimeout(1000);
await page.screenshot({{ path: `${{OUT}}/08_settings_privacy_dark.png`, fullPage: false }});

// 09 Setup Wizard Step 1 (expanded How Studio Works) Dark
await page.goto(`${{BASE}}/setup`, {{ waitUntil: "domcontentloaded" }});
await page.waitForSelector("[data-testid=how-studio-works-banner]", {{ timeout: 15000 }});
await page.waitForTimeout(600);
const exp = page.locator("[data-testid=how-studio-works-banner] button[aria-expanded=false]");
if (await exp.count() > 0) {{
  await exp.click();
  await page.waitForTimeout(300);
}}
await page.screenshot({{ path: `${{OUT}}/09_setup_step1_dark.png`, fullPage: false }});

// 10 Setup Wizard Step 2 (Connect Agent) Dark
await page.getByRole("button", {{ name: /Connect Your Agent/ }}).first().click();
await page.waitForTimeout(700);
await page.screenshot({{ path: `${{OUT}}/10_setup_step2_connect_dark.png`, fullPage: false }});

// 11 Setup Wizard Step 3 (System Readiness) Dark
await page.getByRole("button", {{ name: "3 System Readiness" }}).click();
await page.waitForTimeout(900);
await page.screenshot({{ path: `${{OUT}}/11_setup_step3_readiness_dark.png`, fullPage: false }});

// 12 Setup Wizard Step 4 (Network & Tools) Dark
await page.getByRole("button", {{ name: "4 Network & Tools" }}).click();
await page.waitForTimeout(700);
await page.screenshot({{ path: `${{OUT}}/12_setup_step4_network_dark.png`, fullPage: false }});

await browser.close();
console.log("[capture] Captured all 12 screenshots to", OUT);
"""
    mjs_path = DATA_DIR / "capture.mjs"
    mjs_path.write_text(node_script, encoding="utf-8")
    subprocess.run(["node", str(mjs_path)], cwd=str(REPO / "web"), check=True)
finally:
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except Exception:
        proc.kill()
    shutil.rmtree(DATA_DIR, ignore_errors=True)
    print("[cleanup] Demo server stopped and /tmp/ors-video-demo removed.")
