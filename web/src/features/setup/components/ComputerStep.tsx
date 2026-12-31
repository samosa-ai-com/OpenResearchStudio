import type { RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { LoadError, TextButton } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { Status } from "@/components/ui/status";
import { studioApi } from "@/features/studio/studioApi";
import { copyToClipboard } from "@/lib/clipboard";
import { checkName } from "../constants";
import type { StudioDoctorResponseDTO } from "../types";
import { StepActions } from "./StepActions";

export function ComputerStep({
  titleRef,
  onBack,
  onNext,
}: {
  titleRef: RefObject<HTMLHeadingElement | null>;
  onBack: () => void;
  onNext: () => void;
}) {
  const doctorQuery = useQuery({
    queryKey: ["studio", "doctor"],
    queryFn: () => studioApi.get<StudioDoctorResponseDTO>("/doctor"),
    retry: false,
  });

  const data = doctorQuery.data;
  const coreChecks = (data?.checks ?? []).filter(
    (check) => check.name !== "research_tools" && check.name !== "port_bind"
  );
  const problems = coreChecks.filter((check) => check.status !== "ok");
  const researchTools = data?.research_tools ?? [];
  const missingTools = researchTools.filter((tool) => !tool.installed);
  const installedTools = researchTools.filter((tool) => tool.installed);

  const installMissingPrompt = [
    "Help me install the missing optional research tools reported by OpenResearchStudio's System Readiness check:",
    ...missingTools.map(
      (tool) =>
        `- **${tool.label}** (needed for ${tool.needed_for}): \`${tool.install_command}\``
    ),
    "Ask for my confirmation before running any package-manager install commands, then verify each tool is available on PATH.",
  ].join("\n");

  return (
    <div className="space-y-6">
      <h2
        ref={titleRef}
        tabIndex={-1}
        className="text-lg font-semibold focus:outline-none"
      >
        Is this computer ready?
      </h2>

      {doctorQuery.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-5 w-52" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-10 w-36" />
        </div>
      ) : doctorQuery.isError ? (
        <LoadError
          what="the check"
          error={doctorQuery.error}
          onRetry={() => void doctorQuery.refetch()}
        />
      ) : (
        <>
          {problems.length === 0 ? (
            <Status tone="success">
              Everything the studio needs is here.
            </Status>
          ) : (
            <ul aria-label="Problems" className="divide-y divide-border">
              {problems.map((check) => (
                <li key={check.name} className="space-y-1 py-3">
                  <Status tone={check.status === "fail" ? "danger" : "warning"}>
                    {checkName(check.name)}:{" "}
                    {check.status === "fail" ? "not working" : "look at this"}
                  </Status>
                  <p className="text-sm">{check.message}</p>
                </li>
              ))}
            </ul>
          )}

          {missingTools.length > 0 && (
            <div className="space-y-3">
              <div className="space-y-1">
                <h3 className="text-sm font-medium">Tools you can add</h3>
                <p className="text-sm text-muted-foreground">
                  You can start without them.
                </p>
              </div>
              <ul aria-label="Tools you can add" className="divide-y divide-border">
                {missingTools.map((tool) => (
                  <li key={tool.tool} className="space-y-1 py-3">
                    <p className="text-sm font-medium">{tool.label}</p>
                    <p className="text-sm text-muted-foreground">
                      For {tool.needed_for}.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="break-all font-mono text-sm">
                        {tool.install_command}
                      </code>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-label={`Copy the command for ${tool.label}`}
                        onClick={() =>
                          void copyToClipboard(tool.install_command, {
                            label: "the command",
                          })
                        }
                      >
                        Copy
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
              <AgentPromptButton
                prompt={installMissingPrompt}
                label="Ask your agent to install them"
                testId="ask-agent-install-tools"
              />
            </div>
          )}

          <Fold title="What was checked" hint={`version ${data?.version ?? ""}`}>
            <dl className="space-y-2 text-sm">
              {coreChecks.map((check) => (
                <div
                  key={check.name}
                  className="grid gap-x-4 gap-y-0.5 sm:grid-cols-[12rem_minmax(0,1fr)]"
                >
                  <dt className="font-medium">{checkName(check.name)}</dt>
                  <dd className="break-words text-muted-foreground">
                    {check.message}
                  </dd>
                </div>
              ))}
              {installedTools.map((tool) => (
                <div
                  key={tool.tool}
                  className="grid gap-x-4 gap-y-0.5 sm:grid-cols-[12rem_minmax(0,1fr)]"
                >
                  <dt className="font-medium">{tool.label}</dt>
                  <dd className="break-all font-mono text-muted-foreground">
                    {tool.path ?? ""}
                  </dd>
                </div>
              ))}
            </dl>
          </Fold>

          <TextButton
            disabled={doctorQuery.isFetching}
            onClick={() => void doctorQuery.refetch()}
          >
            {doctorQuery.isFetching ? "Checking..." : "Check again"}
          </TextButton>
        </>
      )}

      <StepActions onBack={onBack} nextLabel="Continue" onNext={onNext} />
    </div>
  );
}
