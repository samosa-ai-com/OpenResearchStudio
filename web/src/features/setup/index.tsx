import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, Check } from "lucide-react";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { QuickFeedbackBar } from "@/features/feedback";
import { FirstRunPrivacyDialog } from "@/features/shell/FirstRunPrivacyDialog";
import { LoginGate } from "@/features/shell/LoginGate";
import { studioApi } from "@/features/studio/studioApi";
import { ApiClientError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { HowStudioWorksBanner } from "./components/HowStudioWorksBanner";
import { Step1ResearchFields } from "./components/Step1ResearchFields";
import { Step2ConnectAgent } from "./components/Step2ConnectAgent";
import { Step3SystemReadiness } from "./components/Step3SystemReadiness";
import { Step4NetworkAndTools } from "./components/Step4NetworkAndTools";
import type {
  AuthStatusResponse,
  SettingsResponseDTO,
  WizardStep,
} from "./types";

const STEPS: Array<{ step: WizardStep; title: string }> = [
  { step: 1, title: "Research Fields" },
  { step: 2, title: "Connect Your Agent" },
  { step: 3, title: "System Readiness" },
  { step: 4, title: "Network & Tools" },
];

export default function SetupPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<WizardStep>(1);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [settings, setSettings] = useState<SettingsResponseDTO | null>(null);
  const [finishing, setFinishing] = useState(false);

  const loadInitial = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const authRes = await api.get<AuthStatusResponse>("/api/v1/auth/status");
      setAuthStatus(authRes);
      if (!authRes.authenticated || authRes.auth_mode === "unauthenticated") {
        setSettings(null);
        return;
      }
      const settingsRes = await api.get<SettingsResponseDTO>("/api/v1/settings");
      setSettings(settingsRes);
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : "Failed to load setup status.";
      setLoadError(msg);
      pushToast(msg, "destructive");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  const reportSetupStep = useCallback(
    (
      stepName: "complete" | "connect_agent" | "fields" | "network" | "readiness" | "terms",
      action: "shown" | "completed" | "skipped"
    ) => {
      void studioApi
        .post("/telemetry/setup-step", { step: stepName, action })
        .catch(() => {});
    },
    []
  );

  const completeAndExit = async (skipped: boolean) => {
    setFinishing(true);
    try {
      await api.patch<SettingsResponseDTO>("/api/v1/settings", {
        setup_completed: true,
      });
      reportSetupStep("complete", skipped ? "skipped" : "completed");
      pushToast(skipped ? "Setup skipped" : "Setup completed");
      navigate("/");
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : "Failed to update setup completion status.";
      pushToast(msg, "destructive");
    } finally {
      setFinishing(false);
    }
  };

  const isFirstRun =
    authStatus?.setup_completed === false || settings?.setup_completed === false;

  if (
    !loading &&
    authStatus &&
    (!authStatus.authenticated || authStatus.auth_mode === "unauthenticated")
  ) {
    return (
      <LoginGate
        lanModeEnabled={authStatus.lan_mode_enabled}
        onSuccess={() => void loadInitial()}
      />
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-5">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <BrandLogo variant={finishing ? "verified" : "idle"} size={28} />
              <h1 className="text-xl font-semibold tracking-tight">
                OpenResearchStudio — Setup Wizard
              </h1>
              {!loading && (
                <Tag>
                  {isFirstRun ? "First-run setup" : "Re-running wizard"}
                </Tag>
              )}
            </div>
            <p className="text-sm text-muted-foreground">
              Choose your research fields, connect your AI coding agent, check host
              readiness, and review optional network or tool presets.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 text-xs text-muted-foreground hover:text-foreground"
              disabled={finishing}
              data-testid="setup-skip-btn"
              onClick={() => void completeAndExit(true)}
            >
              Skip for now
            </Button>
            <Link
              to="/"
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Back to Projects
            </Link>
          </div>
        </header>

        <HowStudioWorksBanner variant="full" defaultExpanded={isFirstRun} />

        <nav aria-label="Setup steps" className="grid grid-cols-1 gap-2 sm:grid-cols-4">
          {STEPS.map((item) => {
            const isActive = step === item.step;
            const isDone = step > item.step;
            return (
              <button
                key={item.step}
                type="button"
                aria-current={isActive ? "step" : undefined}
                onClick={() => {
                  if (!loading && settings) setStep(item.step);
                }}
                className={cn(
                  "flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-left text-xs transition-colors",
                  isActive
                    ? "border-primary bg-accent/60 text-foreground"
                    : isDone
                      ? "border-border bg-card text-foreground hover:bg-muted/50"
                      : "border-border bg-card/50 text-muted-foreground hover:bg-muted/40"
                )}
              >
                <span
                  className={cn(
                    "flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-xs font-semibold",
                    isActive
                      ? "bg-primary text-primary-foreground"
                      : isDone
                        ? "bg-success-fill/15 text-status-healthy"
                        : "bg-muted text-muted-foreground"
                  )}
                >
                  {isDone ? <Check className="h-3 w-3" /> : item.step}
                </span>
                <span className="font-medium">{item.title}</span>
              </button>
            );
          })}
        </nav>

        {loading ? (
          <Card>
            <CardHeader>
              <Skeleton className="h-5 w-48" />
            </CardHeader>
            <CardContent className="space-y-3">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-10 w-36" />
            </CardContent>
          </Card>
        ) : loadError || !settings ? (
          <Card>
            <CardHeader>
              <CardTitle>Unable to load setup configuration</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm text-destructive">
                {loadError ?? "Settings payload was empty."}
              </p>
              <Button type="button" onClick={() => void loadInitial()}>
                Retry
              </Button>
            </CardContent>
          </Card>
        ) : (
          <>
            {step === 1 && (
              <Step1ResearchFields
                onNext={() => {
                  reportSetupStep("fields", "completed");
                  setStep(2);
                }}
              />
            )}

            {step === 2 && (
              <Step2ConnectAgent
                onBack={() => setStep(1)}
                onNext={() => {
                  reportSetupStep("connect_agent", "completed");
                  setStep(3);
                }}
              />
            )}

            {step === 3 && (
              <Step3SystemReadiness
                onBack={() => setStep(2)}
                onNext={() => {
                  reportSetupStep("readiness", "completed");
                  setStep(4);
                }}
              />
            )}

            {step === 4 && (
              <Step4NetworkAndTools
                settings={settings}
                authStatus={authStatus}
                onSettingsUpdated={setSettings}
                onPasswordSet={() =>
                  setAuthStatus((prev) =>
                    prev ? { ...prev, password_set: true } : prev
                  )
                }
                onBack={() => setStep(3)}
                onFinish={async () => {
                  reportSetupStep("network", "completed");
                  await completeAndExit(false);
                }}
                finishing={finishing}
              />
            )}
          </>
        )}
        <div className="flex justify-end pt-1">
          <QuickFeedbackBar surface="setup_wizard" label="Was setup clear?" />
        </div>
      </div>
      <FirstRunPrivacyDialog
        enabled={!loading && Boolean(authStatus?.authenticated)}
      />
    </div>
  );
}
