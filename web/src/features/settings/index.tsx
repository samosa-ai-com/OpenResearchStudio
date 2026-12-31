import { useSearchParams } from "react-router-dom";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { AdminPasswordSection } from "./AdminPasswordSection";
import { AppearanceSection } from "./AppearanceSection";
import { BackupSection } from "./BackupSection";
import { GatewaySettingsSection } from "./GatewaySettingsSection";
import { ModelPresetsSection } from "./ModelPresetsSection";
import { PrivacySettingsSection } from "./PrivacySettingsSection";
import { SecretsVaultSection } from "./SecretsVaultSection";
import { StudioPreferencesSection } from "./StudioPreferencesSection";

type SettingsTabId =
  | "models"
  | "defaults"
  | "appearance"
  | "privacy"
  | "secrets"
  | "network"
  | "security"
  | "backups";

interface SettingsTabDef {
  id: SettingsTabId;
  label: string;
}

const SETTINGS_TABS: SettingsTabDef[] = [
  { id: "models", label: "AI model" },
  { id: "defaults", label: "Defaults" },
  { id: "appearance", label: "Appearance" },
  { id: "privacy", label: "Privacy" },
  { id: "secrets", label: "Secrets" },
  { id: "network", label: "Network" },
  { id: "security", label: "Password" },
  { id: "backups", label: "Backups" },
];

export default function SettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab");
  const activeTab: SettingsTabId =
    rawTab && SETTINGS_TABS.some((t) => t.id === rawTab)
      ? (rawTab as SettingsTabId)
      : "models";

  const setActiveTab = (next: SettingsTabId) => {
    const sp = new URLSearchParams(searchParams);
    if (next === "models") sp.delete("tab");
    else sp.set("tab", next);
    setSearchParams(sp, { replace: true });
  };

  return (
    <div className="space-y-5">
      <h1
        data-focus="page"
        tabIndex={-1}
        className="text-2xl font-semibold tracking-tight focus:outline-none"
      >
        Settings
      </h1>

      <div
        role="tablist"
        onKeyDown={moveAndSelect}
        aria-label="Settings sections"
        className="flex flex-wrap gap-1 border-b border-border"
      >
        {SETTINGS_TABS.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "inline-flex items-center whitespace-nowrap border-b-2 px-2.5 py-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                active
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
              )}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        aria-label={SETTINGS_TABS.find((t) => t.id === activeTab)?.label}
        className="max-w-3xl space-y-6"
      >
        {activeTab === "models" && <ModelPresetsSection />}
        {activeTab === "defaults" && <StudioPreferencesSection />}
        {activeTab === "appearance" && <AppearanceSection />}
        {activeTab === "privacy" && <PrivacySettingsSection />}
        {activeTab === "secrets" && <SecretsVaultSection />}
        {activeTab === "network" && <GatewaySettingsSection />}
        {activeTab === "security" && <AdminPasswordSection />}
        {activeTab === "backups" && <BackupSection />}
      </div>
    </div>
  );
}
