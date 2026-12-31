import { studioApi } from "../studioApi";
import type { SkillRow, SkillsResponse } from "./types";

export const isYours = (skill: SkillRow) =>
  skill.origin === "lab_overlay" || skill.domain === "lab" || skill.source_repo === "custom_skills";

/** The server lists a lab's own skills first. */
export const yourSkillsQuery = {
  queryKey: ["studio", "custom-skills"],
  queryFn: () => studioApi.get<SkillsResponse>("/skills?limit=100&enabled_filter=all"),
};
