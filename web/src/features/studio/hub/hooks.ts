import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FALLBACK_DOMAIN_PACKS } from "../domainPackDefaults";
import { studioApi, type DomainPackInfo } from "../studioApi";

export function useDebounced<T>(value: T, delayMs = 150): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setSettled(value), delayMs);
    return () => window.clearTimeout(id);
  }, [value, delayMs]);
  return settled;
}

/** Turns "biomedical-engineering" into "Biomedical". */
export function useFieldName(): (id: string) => string {
  const { data } = useQuery({
    queryKey: ["studio", "domain-packs"],
    queryFn: () => studioApi.get<{ domain_packs: DomainPackInfo[] }>("/domain-packs"),
  });
  const packs = data?.domain_packs?.length ? data.domain_packs : FALLBACK_DOMAIN_PACKS;
  return (id) => {
    const pack = packs.find((p) => p.id === id);
    if (pack) return pack.short_label || pack.label;
    if (id === "lab") return "Your lab";
    const words = id.replace(/[-_]/g, " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
  };
}
