import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SHOTS = join(tmpdir(), "ors-e2e-screenshots");
mkdirSync(SHOTS, { recursive: true });

test("all OpenResearchStudio desktop screens & flows work end-to-end with zero console errors", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error" && !msg.text().includes("ERR_CONNECTION_REFUSED")) {
      errors.push(`console.error: ${msg.text()}`);
    }
  });

  // 1. Projects page + first-run Terms & Privacy dialog + Ask Agent prompt + create project
  await page.goto("/");
  const firstRunDialog = page.getByTestId("first-run-privacy-dialog");
  if (await firstRunDialog.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
    await page.getByTestId("first-run-accept-btn").click();
    await expect(firstRunDialog).toBeHidden();
  }
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
  await expect(page.getByTestId("ask-agent-create-project")).toBeVisible();
  await page.getByTestId("new-project-btn").click();
  await page.getByTestId("project-name-input").fill("Demo Gait Study");
  await page.getByTestId("project-desc-input").fill("Synthetic E2E validation project");
  await page.getByTestId("create-project-submit").click();
  await expect(page.getByRole("heading", { name: "Demo Gait Study", exact: true })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/01-projects.png`, fullPage: true });

  // 2. Data Organizer — unified dropzone, ZERO manual path typing, Workstation File Browser modal
  await page.goto("/projects/demo-gait-study/data");
  await expect(page.getByRole("heading", { name: /^Data/, level: 1 })).toBeVisible();
  await expect(page.getByText(/Link Large Local Folder/)).toHaveCount(0);
  await expect(page.getByTestId("ask-agent-add-data")).toBeVisible();
  await page.getByTestId("dataset-file-input").setInputFiles({
    name: "sample_gait.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("subject_id,cadence,speed\nS1,110,1.2\nS2,98,0.9\n"),
  });
  await expect(page.getByText("sample_gait.csv").first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/02-data-organizer.png`, fullPage: true });

  // Open Workstation File Browser modal
  await page.getByRole("button", { name: /Browse Workstation Files/i }).click();
  await expect(page.getByRole("button", { name: /Select Current Folder/i })).toBeVisible();
  await expect(page.getByRole("button", { name: "Home", exact: true })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/02b-workstation-fs-browser.png`, fullPage: true });
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // 3. Files & Comments (text + click-to-pin SVG figure)
  await page.goto("/projects/demo-gait-study/files");
  await expect(page.getByRole("heading", { name: "Files & Comments", level: 1 })).toBeVisible();
  await page.getByTestId("comment-body-input").fill("Check method rationale here");
  await page.getByTestId("comment-submit-btn").click();
  await expect(page.getByText("Check method rationale here").first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/03-files-comments.png`, fullPage: true });

  const putResp = await page.request.put("http://127.0.0.1:18795/api/v1/studio/projects/demo-gait-study/file", {
    data: {
      rel_path: "figures/fig1.svg",
      content:
        "<svg xmlns='http://www.w3.org/2000/svg' width='640' height='360'><rect width='640' height='360' fill='#f8fafc'/><circle cx='320' cy='180' r='80' fill='#2563eb' opacity='0.3'/><text x='320' y='185' text-anchor='middle' font-size='20' fill='#0f172a'>Figure 1 — Gait Cadence</text></svg>",
    },
  });
  expect(putResp.ok()).toBeTruthy();

  await page.goto("/projects/demo-gait-study/files");
  await page.getByRole("treeitem", { name: "figures/fig1.svg", exact: true }).click();
  const surface = page.getByTestId("image-pin-surface");
  await expect(surface).toBeVisible();
  await surface.click({ position: { x: 180, y: 120 } });
  await page.getByTestId("comment-body-input").fill("Verify confidence band on Fig 1");
  await page.getByTestId("comment-submit-btn").click();
  await expect(page.getByText("Verify confidence band on Fig 1").first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/03b-figure-pin-comment.png`, fullPage: true });

  // 4. Project overview & gates
  await page.goto("/projects/demo-gait-study/pipeline");
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
  await page.getByRole("main").getByRole("listitem").getByRole("link", { name: /Gate 1 .*Locked/ }).last().click();
  await page.getByRole("button", { name: "Manual Override…" }).click();
  await page.getByTestId("approve-gate_1_direction").click();
  await expect(page.getByText("approved").first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/04-pipeline-gates.png`, fullPage: true });

  // 5. Literature & Paywall Queue
  await page.goto("/projects/demo-gait-study/literature");
  await expect(page.getByRole("heading", { name: "Literature", level: 1 })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/05-literature.png`, fullPage: true });

  // 6. Journal & Submission Readiness
  await page.goto("/projects/demo-gait-study/submission");
  await expect(page.getByRole("heading", { name: "Submission", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: /Run .*Auditors/ }).click();
  await expect(page.getByText("citation_verifier").first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/06-submission.png`, fullPage: true });

  // 7. Skills & Memory — English-only default, click-to-open SkillDetailDrawer, NO Model Presets here
  await page.goto("/hub");
  await expect(page.getByRole("heading", { name: "Skills & Memory", level: 1 })).toBeVisible();
  await expect(page.getByText(/Model Endpoint Presets/)).toHaveCount(0);
  await page.getByTestId("skills-search-input").fill("leakage");
  await expect(page.getByText("leakage-free-ml-training").first()).toBeVisible();
  await page.getByText("leakage-free-ml-training").first().click();
  await expect(page.getByRole("button", { name: "Copy Prompt to Use Skill", exact: true })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/07-hub-skill-drawer.png`, fullPage: true });
  await page.keyboard.press("Escape");

  // Switch Language dropdown to Chinese / Mandarin (zh) and verify Off + Translate button
  await page.getByLabel("Clear search").click();
  await page.getByRole("button", { name: "More filters" }).click();
  await page.getByLabel("Filter by language").selectOption("zh");
  const zhCard = page
    .getByRole("main")
    .getByRole("listitem")
    .filter({ hasText: /nsfc-grant-writer|academic-writing-skills-zh-cn/ })
    .first();
  await expect(zhCard).toBeVisible();
  await expect(zhCard.getByText("Off", { exact: true })).toBeVisible();
  await zhCard
    .getByRole("button", { name: /nsfc-grant-writer|academic-writing-skills-zh-cn/ })
    .click();
  await expect(
    page.getByRole("button", { name: "Translate to English via Agent", exact: true })
  ).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/07c-hub-non-english.png`, fullPage: true });
  await page.keyboard.press("Escape");

  // Switch to the Memory tab
  await page.getByRole("tab", { name: /^Memory/ }).click();
  await page.screenshot({ path: `${SHOTS}/07b-hub-memory.png`, fullPage: true });

  // 8. Access & Roles — one device, its roles, and what the first of them may use
  await page.goto("/clients");
  await expect(page.getByRole("tab", { name: /^Lead Researcher/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Studio tools" })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/08-access-roles.png`, fullPage: true });

  // 9. Connect Agent — single-agent default, a token, and the message that lets it set itself up
  await page.goto("/snippets");
  await expect(page.getByRole("heading", { name: "Connect Agent", level: 1 })).toBeVisible();
  await expect(page.getByTestId("copy-self-setup-prompt")).toBeVisible();
  const snippetsText = await page.locator("body").innerText();
  expect(snippetsText).toContain("OpenResearchStudio");
  await page.getByRole("button", { name: "Create token" }).click();
  await expect(page.getByText(/ors_/i).first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/08b-connect-agent.png`, fullPage: true });

  // 10. Upstream MCP Tools
  await page.goto("/servers");
  await expect(page.getByRole("heading", { name: "Upstream Tools", level: 1 })).toBeVisible();
  await expect(page.getByTestId("ask-agent-add-server")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/09-upstream-tools.png`, fullPage: true });

  // 10b. Live Logs & Audit Trail
  await page.goto("/logs");
  await expect(page.getByRole("heading", { name: "Logs & Audit", level: 1 })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/09b-logs-audit.png`, fullPage: true });

  // 11. Settings — Desktop tabs + interactive Model Endpoint Presets + Coming Soon AIR cards
  await page.goto("/settings");
  await expect(page.getByRole("button", { name: /Model Endpoints & AIR/i }).or(page.getByRole("tab", { name: /Model Endpoints & AIR/i }))).toBeVisible();
  await page.getByText("Local-Only (Ollama / vLLM / ROCm / CUDA)").first().click();
  await expect(page.getByText("Editing", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Save & Set Active Preset/i }).first()).toBeVisible();
  await page.getByText("Samosa AI AIR — Zero Data Retention (ZDR)").first().click();
  await expect(page.getByTestId("preset-coming-soon-panel")).toBeVisible();
  await expect(page.getByTestId("request-interest-zdr")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/10-settings-presets.png`, fullPage: true });

  // Switch to Studio Defaults tab
  await page.getByRole("tab", { name: /Studio Defaults/i }).click();
  await expect(page.getByText("English Only (Recommended)")).toBeVisible();
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${SHOTS}/10b-settings-defaults.png`, fullPage: true });

  expect(errors, `Unexpected console/page errors: ${errors.join("\n")}`).toEqual([]);
});
