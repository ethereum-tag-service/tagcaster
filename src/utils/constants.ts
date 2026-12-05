/**
 * Tagcaster Processor Constants
 */

import type { Hash } from "viem";

/**
 * Transaction hash recorded on jobs in DRY_RUN mode, where nothing is
 * broadcast. A sentinel that cannot be a real transaction hash (the
 * probability of a real hash being all 'd' characters is negligible).
 *
 * Used by src/submitter/store.ts (markDryRun).
 */
export const DRY_RUN_MOCK_HASH = `0x${"d".repeat(64)}` as Hash;
