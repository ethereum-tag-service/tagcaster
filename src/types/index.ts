// ============ Farcaster/Tagcaster Types ============

/**
 * Extracted hashtag with normalization matching ETS contract.
 */
export interface ExtractedHashtag {
  /** Exact input as provided (e.g., "#BiTCOin") */
  originalInput: string;
  /** Display-friendly version (currently same as input) */
  displayVersion: string;
  /** Normalized lowercase without # prefix (e.g., "bitcoin") */
  machineName: string;
  /** Position (index) in the original text where the hashtag starts */
  position: number;
}
