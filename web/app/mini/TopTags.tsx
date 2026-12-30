import { getAllTags } from "@/lib/subgraph";
import { loadSubgraph } from "@/lib/view/load";
import { plural } from "@/lib/view/totals";
import { TopTagList, type ListTag } from "./TopTagList";
import styles from "./mini.module.css";

/**
 * The mini home's tag list (server): every tag with its all-time record count, most used first (getAllTags, as the
 * site's /tags page), shown a page at a time by TopTagList. Only the fields a row shows cross to the browser.
 */
export async function TopTags() {
  const all = await loadSubgraph("all tags", getAllTags);
  if (!all.ok) return <p className={styles.quiet}>Couldn&apos;t load tags from the ETS subgraph right now.</p>;
  if (all.value.tags.length === 0) return <p className={styles.quiet}>No tags yet.</p>;
  const tags: ListTag[] = all.value.tags.map((t) => ({ display: t.display, machineName: t.machineName, recordCount: t.recordCount }));
  return (
    <>
      <p className={styles.note}>{plural(tags.length, "tag", "tags")}</p>
      <TopTagList tags={tags} />
    </>
  );
}
