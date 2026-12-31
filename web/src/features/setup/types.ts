import type { ApiSchemas } from "@/lib/api";

export type AuthStatusResponse = ApiSchemas["AuthStatusResponse"];
export type SettingsResponseDTO = ApiSchemas["SettingsResponseDTO"];
export type AgentListResponse = ApiSchemas["AgentListResponse"];

export type WizardStep = 1 | 2 | 3 | 4;

export interface DoctorCheckDTO {
  name: string;
  status: "ok" | "warn" | "fail";
  message: string;
  details: Record<string, unknown>;
}

export interface ResearchToolStatusDTO {
  tool: string;
  label: string;
  installed: boolean;
  path: string | null;
  needed_for: string;
  install_command: string;
}

export interface StudioDoctorResponseDTO {
  version: string;
  platform: string;
  status: "ok" | "warn" | "fail";
  checks: DoctorCheckDTO[];
  research_tools: ResearchToolStatusDTO[];
}
