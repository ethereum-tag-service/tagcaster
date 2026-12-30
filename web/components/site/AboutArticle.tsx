import Link from "next/link";
import type { ReactNode } from "react";
import { NewTabLink } from "@/components/site/NewTabLink";
import detail from "@/app/detail.module.css";
import { ETS_URL, FARCASTER_FEEDBACK_URL, MINIAPP_URL, REPO_PUBLIC, REPO_URL } from "@/lib/site";
import styles from "./about.module.css";

/** The about page's meta description (site and mini app). */
export const ABOUT_DESCRIPTION = "Follow hashtags on Farcaster: how Tagcaster works and what it stores.";

/**
 * "Your data", first paragraph. Owner-approved (2026-12-30, tagcaster-88r.41; the sign-in sentence, owner-approved
 * 2026-12-30, tagcaster-88r.52: the 30-day session on Farcaster web); the mini app and the site end differently.
 */
export const YOUR_DATA_MINI =
  "Your follows are private. To show you their casts, Tagcaster stores your Farcaster ID, the tags you follow, and when you first followed one. On the web, it also keeps you signed in for 30 days. Delete it here any time.";
export const YOUR_DATA_SITE =
  "Your follows are private. To show you their casts, Tagcaster stores your Farcaster ID, the tags you follow, and when you first followed one. On the web, it also keeps you signed in for 30 days. Delete it any time from the info page in the mini app.";

const STEPS = [
  { title: "Cast with a hashtag", text: "Just write it, like you always have." },
  { title: "We put it onchain, credited to you", text: "It's free, and there's nothing to sign." },
  { title: "The tag's followers see your cast", text: "Even if they don't follow you." },
] as const;

/**
 * The about page, shared by the site's /about and the mini app's /mini/about (the info page). Copy and layout: bead
 * tagcaster-88r.41, "Info page".
 *
 * `miniApp`: the button opens Top tags (`topTagsHref`, passed by the mini page: site components never name /mini paths,
 * lib/__tests__/site-links-to-mini.test.ts), "Your data" ends with "Delete it here any time." followed by
 * `deleteControl` (the delete button), and the analytics line describes the mini app's one open event
 * (lib/mini/analytics.ts). On the site the button opens the mini app (`miniAppUrl`, the Universal Link, a plain new-tab
 * link) and is left out while that is unknown.
 *
 * "Your data" says what Tagcaster's database holds per person. A change that stores more personal data (digests, a send
 * log, share codes) updates it, with owner approval, and deletePersonData in lib/db/person.ts.
 */
export function AboutArticle({
  miniApp = false,
  deleteControl,
  topTagsHref,
  miniAppUrl = MINIAPP_URL,
}: { miniApp?: boolean; deleteControl?: ReactNode; topTagsHref?: string; miniAppUrl?: string | null } = {}) {
  return (
    <article className={`${detail.column} ${detail.prose} ${styles.about}`}>
      <h1>Follow hashtags on Farcaster.</h1>
      <p className={styles.lead}>Pick a tag, and its casts come to you, whoever wrote them.</p>
      {miniApp ? (
        topTagsHref ? (
          <Link href={topTagsHref} className={styles.primary}>
            Find a tag to follow
          </Link>
        ) : null
      ) : miniAppUrl ? (
        <NewTabLink href={miniAppUrl} className={styles.primary}>
          Open in Farcaster
        </NewTabLink>
      ) : null}

      <section className={styles.section} aria-labelledby="your-hashtags">
        <h2 id="your-hashtags">Your hashtags work too</h2>
        <ol className={styles.steps}>
          {STEPS.map((step, i) => (
            <li key={step.title} className={styles.step}>
              <span className={styles.number} aria-hidden="true">
                {i + 1}
              </span>
              <span>
                <span className={styles.stepTitle}>{step.title}</span>
                <span className={styles.stepText}>{step.text}</span>
              </span>
            </li>
          ))}
        </ol>
      </section>

      <section className={styles.section} aria-labelledby="why-onchain">
        <h2 id="why-onchain">Why onchain?</h2>
        <p>
          So your hashtags aren&apos;t locked inside one app. They&apos;re public records that anyone can build on, made
          with the <NewTabLink href={ETS_URL}>Ethereum Tag Service</NewTabLink>.
        </p>
      </section>

      <section className={styles.section} aria-labelledby="your-data">
        <h2 id="your-data">Your data</h2>
        <p>{miniApp ? YOUR_DATA_MINI : YOUR_DATA_SITE}</p>
        {miniApp ? deleteControl : null}
        <p>
          Tags on casts are public. Delete a cast and we stop showing it, but its record and a short excerpt stay
          onchain.
        </p>
        {miniApp ? (
          <p>
            We count how often the app is opened, and from where. That count carries nothing about your Farcaster
            account.
          </p>
        ) : (
          <p>This site uses Google Analytics, which sets cookies, and Vercel Web Analytics, which doesn&apos;t.</p>
        )}
      </section>

      <section className={styles.section} aria-label="Feedback and source">
        <p>
          Ideas? Bugs? <NewTabLink href={FARCASTER_FEEDBACK_URL}>Cast to @tagcaster</NewTabLink>
        </p>
        {REPO_PUBLIC ? (
          <p>
            <NewTabLink href={REPO_URL}>Source code</NewTabLink>
          </p>
        ) : null}
      </section>
    </article>
  );
}
