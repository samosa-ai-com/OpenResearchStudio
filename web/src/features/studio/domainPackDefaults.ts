import type { DomainPackInfo } from "./studioApi";

/** Shown until the studio has answered with the fields that are installed. */
export const FALLBACK_DOMAIN_PACKS: DomainPackInfo[] = [
  { id: "biomedical-engineering", label: "Biomedical Engineering & Clinical AI", short_label: "Biomedical", description: "" },
  { id: "mathematics", label: "Mathematics & Computational Theory", short_label: "Mathematics", description: "" },
  { id: "computer-science-ai", label: "Computer Science & AI/ML", short_label: "CS & AI/ML", description: "" },
  { id: "physics-and-engineering", label: "Physics & Applied Engineering", short_label: "Physics & Eng", description: "" },
];
