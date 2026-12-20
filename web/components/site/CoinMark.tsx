import styles from "./CoinMark.module.css";

/** Plain-language label for a tag that has been minted into a TAG coin. */
export const COIN_LABEL = "Has a TAG coin";

/**
 * Small coin glyph marking a tag that has a TAG coin. Decorative: callers put
 * COIN_LABEL in text (sr-only or visible) next to it.
 */
export function CoinMark({ className }: { className?: string }) {
  return (
    <svg
      className={className ? `${styles.mark} ${className}` : styles.mark}
      viewBox="0 0 12 12"
      width="12"
      height="12"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="6" cy="6" r="5.5" className={styles.face} />
      <circle cx="6" cy="6" r="3" className={styles.ring} />
    </svg>
  );
}
