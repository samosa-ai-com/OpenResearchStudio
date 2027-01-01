import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskViewport } from "@/components/ui/ask";
import { HostResources } from "@/features/dashboard/HostResources";
import FilesCommentsPage from "./FilesCommentsPage";
import { agentPrompts } from "./agentPrompts";

function jsonResp(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Milestone 10 — Remote-Agent MCP Intelligence & Workspace Symlink Discipline", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("HostResources renders Studio Host Machine with hostname and host-scope notice", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).includes("/hub/host-resources")) {
        return jsonResp({
          studio_hostname: "lab-workstation-01",
          measured_machine: "studio_host",
          scope_notice: "Applies to Studio host-executed MCP tools only.",
          cpu_cores_logical: 16,
          ram_free_gb: 48,
          ram_total_gb: 64,
          gpus: [],
          disks: [{ path: "/", free_gb: 500, total_gb: 1000 }],
        });
      }
      return jsonResp({});
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <HostResources />
      </QueryClientProvider>
    );
    expect(await screen.findByText("Studio Host Machine")).toBeInTheDocument();
    expect(screen.getByText("lab-workstation-01")).toBeInTheDocument();
    expect(screen.queryByText("This Computer")).not.toBeInTheDocument();
  });

  it("agentPrompts includes remote-safe tools, rigor/autonomy guidance, and symlink discipline", () => {
    expect(agentPrompts.createProject()).toContain("rigor_mode");
    expect(agentPrompts.createProject()).toContain("requested_autonomy_mode");
    expect(agentPrompts.manageGates("demo")).toContain("gate_autonomy_grant");

    expect(agentPrompts.addUpstreamServer()).toContain("studio__install_mcp_preset");
    expect(agentPrompts.addUpstreamServer()).toContain("studio__add_upstream_server");
    expect(agentPrompts.addUpstreamServer()).toContain("studio__list_vault_secrets");

    expect(agentPrompts.debugDiagnostics("/host/diag")).toContain("studio__get_diagnostics_summary");
    expect(agentPrompts.mineLiteratureDatasets("demo")).toContain("studio__download_open_dataset");
    expect(agentPrompts.addDataset("demo")).toContain("studio__download_open_dataset");
    expect(agentPrompts.addDataset("demo")).toContain("allowed_data_roots");

    expect(agentPrompts.configureModelPreset("Local", "local", "http://127.0.0.1:11434")).toContain(
      "Studio host machine"
    );
    expect(agentPrompts.selfConfigureHarness("http://100.64.0.1:8790/mcp")).toContain(
      "studio__link_workspace_artifact"
    );
    expect(agentPrompts.selfConfigureHarness("http://100.64.0.1:8790/mcp")).toContain(
      "studio__get_diagnostics_summary"
    );
    expect(agentPrompts.configureStudioDefaults()).toContain("studio__get_studio_config");
    expect(agentPrompts.searchLiterature("demo")).toContain("studio__resolve_paywalled_papers");
    expect(agentPrompts.createCustomSkill()).toContain("studio__create_custom_skill");
    expect(agentPrompts.translateSkillToEnglish("s1", "Demo")).toContain("studio__create_custom_skill");
    expect(agentPrompts.syncProjectPhaseAndGates("demo", "drift")).toContain(
      "studio__link_workspace_artifact"
    );
  });

  it("FilesCommentsPage renders Linked external badge and disables Save/Edit on linked artifacts", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/comments")) {
        return jsonResp({ comments: [] });
      }
      if (url.includes("/file?path=results%2Fext_run%2Freport.md")) {
        return jsonResp({
          path: "results/ext_run/report.md",
          size: 42,
          is_binary: false,
          is_linked_external: true,
          read_only: true,
          content: "# External Report\nRead-only result.\n",
        });
      }
      if (url.endsWith("/files")) {
        return jsonResp({
          files: [
            {
              path: "results/ext_run/report.md",
              size: 42,
              is_symlink: true,
              is_linked_external: true,
              via_workspace_link: "results/ext_run",
              ext: ".md",
            },
          ],
          directories: [],
          root_path: "/tmp/demo",
        });
      }
      return jsonResp({});
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/projects/demo/files?path=results/ext_run/report.md"]}>
          <AskViewport />
          <Routes>
            <Route path="/projects/:slug/files" element={<FilesCommentsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    const badge = await screen.findByTestId("linked-external-badge");
    expect(badge).toHaveTextContent("Linked external");
    await waitFor(() => {
      expect(screen.getByText("Read-only external link")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /^Save\*?$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^edit$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^split$/i })).not.toBeInTheDocument();

    // Also verify FullscreenModal hides Save/Edit on linked external files
    const expandBtn = screen.getByRole("button", { name: /expand file preview fullscreen/i });
    expandBtn.click();
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^Save\*?$/ })).not.toBeInTheDocument();
    });
  });
});
