/** The four built-in roles, in a few words each. */
export const ROLE_SUMMARY: Record<string, string> = {
  "lead-researcher": "Runs the research. Most people only need this one.",
  reviewer: "Reads a project and writes a review.",
  "advisory-qa": "Answers questions. Cannot change anything.",
  "data-curator": "Adds and checks datasets.",
};

const ROLE_ORDER = Object.keys(ROLE_SUMMARY);

/** Built-in roles first, the one for most people at the top. */
export function sortRoles<T extends { slug: string; display_name: string }>(roles: T[]): T[] {
  const rank = (role: T) => {
    const at = ROLE_ORDER.indexOf(role.slug);
    return at === -1 ? ROLE_ORDER.length : at;
  };
  return [...roles].sort((a, b) => rank(a) - rank(b) || a.display_name.localeCompare(b.display_name));
}
