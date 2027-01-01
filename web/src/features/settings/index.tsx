import { useSearchParams } from "react-router-dom";
import {
  Database,
  Eye,
  KeyRound,
  Lock,
  MessageSquarePlus,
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
import { FeedbackSettingsSection } from "./FeedbackSettingsSection";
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
  | "legal"
  | "feedback";

interface SettingsTabDef {
  id: SettingsTabId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

interface SettingsGroupDef {
  heading: string;
  items: SettingsTabDef[];
}

const SETTINGS_GROUPS: SettingsGroupDef[] = [
  {
    heading: "Workspace",
    items: [
      { id: "models", label: "Model Endpoints", icon: ShieldCheck },
      { id: "defaults", label: "Studio Defaults", icon: SlidersHorizontal },
      { id: "appearance", label: "Appearance", icon: Palette },
    ],
  },
  {
    heading: "Access & Security",
    items: [
      { id: "secrets", label: "Secrets Vault", icon: KeyRound },
      { id: "network", label: "Network & Access", icon: Server },
      { id: "security", label: "Admin Password", icon: Lock },
    ],
  },
  {
    heading: "Data & Compliance",
    items: [
      { id: "backups", label: "Backups & Restore", icon: Database },
      { id: "privacy", label: "Privacy & Telemetry", icon: Eye },
      { id: "legal", label: "Legal & Terms", icon: Scale },
    ],
  },
  {
    heading: "Support & Feedback",
    items: [
      { id: "feedback", label: "Send Feedback", icon: MessageSquarePlus },
    ],
  },
];

const SETTINGS_TABS: SettingsTabDef[] = SETTINGS_GROUPS.flatMap((g) => g.items);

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
    if (next !== "legal") sp.delete("doc");
    setSearchParams(sp, { replace: true });
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Configure model endpoints, Studio defaults, security, backups, privacy, legal terms, and feedback.
        </p>
      </div>

      <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:gap-6">
        {/* Single responsive grouped Settings nav (horizontal strip below lg, grouped vertical sidebar on lg+) */}
        <nav
          role="tablist"
          aria-label="Settings sections"
          onKeyDown={moveAndSelect}
          className="flex flex-row gap-1.5 overflow-x-auto border-b border-border pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:w-56 lg:shrink-0 lg:flex-col lg:gap-0 lg:space-y-4 lg:overflow-visible lg:border-b-0 lg:pb-0"
        >
          {SETTINGS_GROUPS.map((group) => (
            <div key={group.heading} className="contents lg:block lg:space-y-1">
              <p className="hidden px-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground lg:block">
                {group.heading}
              </p>
              <div className="contents lg:block lg:space-y-0.5">
                {group.items.map((tab) => {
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
                        "inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:flex lg:w-full lg:text-sm",
                        active
                          ? "bg-accent text-foreground shadow-xs"
                          : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                      )}
                    >
                      <Icon
                        className={cn(
                          "h-4 w-4 shrink-0",
                          tab.id === "feedback"
                            ? "text-teal-700 dark:text-teal-300"
                            : active && "text-primary"
                        )}
                        aria-hidden="true"
                      />
                      <span className="truncate">{tab.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div
          role="tabpanel"
          aria-label={SETTINGS_TABS.find((t) => t.id === activeTab)?.label}
          className="min-w-0 flex-1"
        >
          {activeTab === "models" && <ModelPresetsSection />}
          {activeTab === "defaults" && <StudioPreferencesSection />}
          {activeTab === "appearance" && <AppearanceSection />}
          {activeTab === "privacy" && <PrivacySettingsSection />}
          {activeTab === "secrets" && <SecretsVaultSection />}
          {activeTab === "network" && <GatewaySettingsSection />}
          {activeTab === "security" && <AdminPasswordSection />}
          {activeTab === "backups" && <BackupSection />}
          {activeTab === "legal" && <LegalSettingsSection />}
          {activeTab === "feedback" && <FeedbackSettingsSection />}
        </div>
      </div>
    </div>
  );
}
