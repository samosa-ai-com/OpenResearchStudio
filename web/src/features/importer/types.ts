import type { ApiSchemas } from "@/lib/api";

export type LocalScanSource = ApiSchemas["LocalScanSourceDTO"];
export type LocalScanResponse = ApiSchemas["LocalScanResponseDTO"];
export type ImportFormat = ApiSchemas["ImportParseRequestDTO"]["format"];
export type DetectedFormat = ApiSchemas["ImportParseResponseDTO"]["detected_format"];
export type ImportParseRequest = ApiSchemas["ImportParseRequestDTO"];
export type ImportParseResponse = ApiSchemas["ImportParseResponseDTO"];
export type ImportCandidate = ApiSchemas["ImportCandidateDTO"];
export type ImportCommitItem = ApiSchemas["ImportCommitItemDTO"];
export type ImportCommitRequest = ApiSchemas["ImportCommitRequestDTO"];
export type ImportCommitResponse = ApiSchemas["ImportCommitResponseDTO"];
export type ImportCommitResult = ApiSchemas["ImportCommitResultDTO"];

export type ParseOrigin =
  | { kind: "inline"; content: string }
  | { kind: "local_scan"; sourceId: string; displayName: string; path: string };
