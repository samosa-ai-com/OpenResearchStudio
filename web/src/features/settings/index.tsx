import { useSearchParams } from "react-router-dom";
import {
  Database,
  Eye,
  KeyRound,
  Lock,
  Palette,
  Scale,
  Server,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { AdminPasswordSection } from "./AdminPasswordSection";
import { AppearanceSection } from "./AppearanceSection";
import { BackupSection } from "./BackupSection";
import { GatewaySettingsSection } from "./GatewaySettingsSection";
import { LegalSettingsSection } from "./LegalSettingsSection";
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
  | "backups"
  | "legal";

interface SettingsTabDef {
  id: SettingsTabId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const SETTINGS_TABS: SettingsTabDef[] = [
  { id: "models", label: "Model Endpoints & AIR", icon: ShieldCheck },
  { id: "defaults", label: "Studio Defaults", icon: SlidersHorizontal },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "privacy", label: "Privacy", icon: Eye },
  { id: "secrets", label: "Secrets Vault", icon: KeyRound },
  { id: "network", label: "Network & Access", icon: Server },
  { id: "security", label: "Admin Security", icon: Lock },
  { id: "backups", label: "Backups", icon: Database },
  { id: "legal", label: "Legal & Terms", icon: Scale },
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
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Configure model endpoints, Studio defaults, appearance, write-only credentials,
          network bindings, admin security, backups, and legal terms.
        </p>
      </div>

      {/* Desktop Tabs */}
      <div
        role="tablist" onKeyDown={moveAndSelect}
        aria-label="Settings sections"
        className="flex flex-wrap gap-1 border-b border-border"
      >
        {SETTINGS_TABS.map((tab) => {
          const Icon = tab.icon;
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
                "inline-flex items-center gap-2 whitespace-nowrap border-b-2 px-2.5 py-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                active
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
              )}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      <div role="tabpanel" aria-label={SETTINGS_TABS.find((t) => t.id === activeTab)?.label}>
        {activeTab === "models" && <ModelPresetsSection />}
        {activeTab === "defaults" && <StudioPreferencesSection />}
        {activeTab === "appearance" && <AppearanceSection />}
        {activeTab === "privacy" && <PrivacySettingsSection />}
        {activeTab === "secrets" && <SecretsVaultSection />}
        {activeTab === "network" && <GatewaySettingsSection />}
        {activeTab === "security" && <AdminPasswordSection />}
        {activeTab === "backups" && <BackupSection />}
        {activeTab === "legal" && <LegalSettingsSection />}
      </div>
    </div>
  );
}
