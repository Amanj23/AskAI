/** Catalog-level business settings. Each one is a disclosed assumption (docs/DECISIONS.md). */
export const CATALOG_CONFIG = {
  /** D-10 / A-09: a user is "available" for new assignments below this many open tasks. */
  teamCapacityOpenTasks: 15,
  /** Default search page size and hard cap (mirrors the search factory). */
  searchDefaultLimit: 25,
  searchMaxLimit: 200,
} as const;
