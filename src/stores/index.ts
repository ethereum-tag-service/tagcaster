/**
 * Tagcaster Stores
 *
 * Tag job queue storage abstraction.
 */

import { PostgresTagJobStore } from "./PostgresTagJobStore.js";
import type { TagJobStore } from "./TagJobStore.js";

// Singleton instance for efficient reuse
let _tagJobStore: TagJobStore | null = null;

/**
 * Get the TagJobStore singleton instance.
 *
 * Returns a shared instance for efficient connection pooling and resource usage.
 * Currently only PostgresTagJobStore is supported, using the dedicated Tagcaster Postgres database.
 *
 * @returns TagJobStore singleton instance
 */
export function getTagJobStore(): TagJobStore {
  if (_tagJobStore === null) {
    _tagJobStore = new PostgresTagJobStore();
  }
  return _tagJobStore;
}

// Re-export types and classes
// biome-ignore lint/performance/noBarrelFile: Established pattern for clean imports
export { PostgresTagJobStore } from "./PostgresTagJobStore.js";
export type { TagJob, TagJobInput, TagJobStatus, TagJobStore } from "./TagJobStore.js";
