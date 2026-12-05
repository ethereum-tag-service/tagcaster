/** A tag's display form with exactly one leading "#". */
export function hashtag(display: string): string {
  return display.startsWith("#") ? display : `#${display}`;
}
