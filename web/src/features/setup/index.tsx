import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { Check } from "lucide-react";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { LoadError } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { factLinkClass } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { FirstRunPrivacyDialog } from "@/features/shell/FirstRunPrivacyDialog";
import { LoginGate } from "@/features/shell/LoginGate";
import { studioApi } from "@/features/studio/studioApi";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { AgentStep } from "./components/AgentStep";
import { ComputerStep } from "./components/ComputerStep";
import { FieldsStep } from "./components/FieldsStep";
import { NetworkStep } from "./components/NetworkStep";
import { STEPS } from "./constants";
import type {
  AuthStatusResponse,
  SettingsResponseDTO,
  WizardStep,
} from "./types";

export default function SetupPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<WizardStep>(1);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [settings, setSettings] = useState<SettingsResponseDTO | null>(null);
  const [finishing, setFinishing] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const previousStep = useRef<WizardStep | null>(null);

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
      setLoadError(
        err instanceof Error ? err : new Error("Could not load setup.")
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  useEffect(() => {
    if (previousStep.current !== null && previousStep.current !== step) {
      titleRef.current?.focus();
    }
    previousStep.current = step;
  }, [step]);

  const reportSetupStep = useCallback(
    (
      stepName: "complete" | "connect_agent" | "fields" | "network" | "readiness" | "terms",
      action: "shown" | "completed"
    ) => {
      void studioApi
        .post("/telemetry/setup-step", { step: stepName, action })
        .catch(() => {});
    },
    []
  );

  const completeAndExit = async () => {
    setFinishing(true);
    try {
      await api.patch<SettingsResponseDTO>("/api/v1/settings", {
        setup_completed: true,
      });
      reportSetupStep("complete", "completed");
      // The other pages may still hold what was true before.
      void queryClient.invalidateQueries();
      pushToast("Setup finished");
      navigate("/");
    } finally {
      setFinishing(false);
    }
  };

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
      <main className="mx-auto max-w-3xl space-y-8 px-4 py-8 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <BrandLogo variant={finishing ? "verified" : "idle"} size={28} />
            <h1
              data-focus="page"
              tabIndex={-1}
              className="text-xl font-semibold tracking-tight focus:outline-none"
            >
              Setup Wizard
            </h1>
          </div>
          <Link to="/" className={factLinkClass}>
            Back to Projects
          </Link>
        </header>

        <nav aria-label="Setup steps">
          <ol className="flex flex-wrap items-center gap-x-5 gap-y-2">
            {STEPS.map((item) => {
              const isActive = step === item.step;
              const isDone = step > item.step;
              return (
                <li key={item.step}>
                  <button
                    type="button"
                    aria-label={item.name}
                    aria-current={isActive ? "step" : undefined}
                    disabled={loading || !settings}
                    onClick={() => setStep(item.step)}
                    className={cn(
                      "flex min-h-8 items-center gap-2 rounded-sm text-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
                      isActive
                        ? "font-semibold text-foreground"
                        : "text-muted-foreground"
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-medium",
                        isActive
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground"
                      )}
                    >
                      {isDone ? <Check className="h-3 w-3" /> : item.step}
                    </span>
                    <span
                      className={cn("font-medium", !isActive && "hidden sm:inline")}
                    >
                      {item.name}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        {loading ? (
          <div className="space-y-3">
            <Skeleton className="h-6 w-52" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-28 w-full" />
          </div>
        ) : loadError ? (
          <LoadError
            what="the setup"
            error={loadError}
            onRetry={() => void loadInitial()}
          />
        ) : !settings ? (
          <LoadError
            what="the setup"
            error={new Error("The setup settings were empty.")}
            onRetry={() => void loadInitial()}
          />
        ) : (
          <>
            {step === 1 && (
              <FieldsStep
                titleRef={titleRef}
                onNext={() => {
                  reportSetupStep("fields", "completed");
                  setStep(2);
                }}
              />
            )}

            {step === 2 && (
              <AgentStep
                titleRef={titleRef}
                onBack={() => setStep(1)}
                onNext={() => {
                  reportSetupStep("connect_agent", "completed");
                  setStep(3);
                }}
              />
            )}

            {step === 3 && (
              <ComputerStep
                titleRef={titleRef}
                onBack={() => setStep(2)}
                onNext={() => {
                  reportSetupStep("readiness", "completed");
                  setStep(4);
                }}
              />
            )}

            {step === 4 && (
              <NetworkStep
                titleRef={titleRef}
                settings={settings}
                authStatus={authStatus}
                onSettingsUpdated={setSettings}
                onPasswordSet={() =>
                  setAuthStatus((prev) =>
                    prev ? { ...prev, password_set: true } : prev
                  )
                }
                onBack={() => setStep(3)}
                onComplete={async () => {
                  reportSetupStep("network", "completed");
                  await completeAndExit();
                }}
              />
            )}
          </>
        )}
      </main>
      <FirstRunPrivacyDialog
        enabled={!loading && Boolean(authStatus?.authenticated)}
      />
    </div>
  );
}
