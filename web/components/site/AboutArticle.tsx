import type { ReactNode } from "react";
import { NewTabLink } from "@/components/site/NewTabLink";
import styles from "@/app/detail.module.css";
import { etscanChannelUrl } from "@/lib/links";
import { ETS_URL, FARCASTER_FEEDBACK_URL, FEEDBACK_EMAIL, NEW_ISSUE_URL, REPO_PUBLIC, REPO_URL } from "@/lib/site";

/** The about page's meta description (site and mini app). */
export const ABOUT_DESCRIPTION = "What Tagcaster does and where the viewer's data comes from.";

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** The channel address from runtime env: pages that render this are dynamic. */
function channelAddress(): string | null {
  const raw = process.env.TAGCASTER_CHANNEL_ADDRESS?.trim();
  return raw && ADDRESS_RE.test(raw) ? raw : null;
}

/**
 * The about text, shared by the site's /about and the mini app's /mini/about. `miniApp`: the analytics section says
 * what the mini app does (no page views, one open event: lib/mini/analytics.ts), and "Your data" ends with
 * `deleteControl` (the mini app's Delete my data) instead of a pointer to the mini app.
 *
 * "Your data" lists what Tagcaster's database holds per person. A change that stores more (digests, a send log,
 * share codes) updates it, and deletePersonData in lib/db/person.ts.
 */
export function AboutArticle({ miniApp = false, deleteControl }: { miniApp?: boolean; deleteControl?: ReactNode } = {}) {
  const channel = channelAddress();
  const channelLink = channel ? etscanChannelUrl(channel) : null;
  return (
    <article className={`${styles.column} ${styles.prose}`}>
      <h1>About Tagcaster</h1>

      <h2>What it does</h2>
      <p>
        Tagcaster reads hashtags in Farcaster casts. For each cast with hashtags, it writes the cast and its hashtags
        (up to 5) to the Ethereum Tag Service on Base Sepolia as a tagging record. The record is attributed to the cast
        author&apos;s wallet.
      </p>
      <p>
        Tagcaster pays to record your hashtags. You only need{" "}
        <NewTabLink href={`${ETS_URL}/faucet`}>Base Sepolia ETH</NewTabLink> if you want to send your own
        transactions, such as minting a coin on t4.ag.
      </p>

      <h2>Where the data comes from</h2>
      <ul>
        <li>Tagging records, tags and taggers: the ETS subgraph.</li>
        <li>Cast text, authors and embeds: Farcaster, through Neynar.</li>
      </ul>

      <h2>Records and casts</h2>
      <p>
        Tagging records are stored onchain. Casts can be deleted on Farcaster. When a cast is deleted, its record
        stays onchain and the viewer leaves it out of its feeds. New records store a short excerpt of the cast text,
        and the excerpt stays onchain even if the cast is deleted.
      </p>

      <h2>Analytics</h2>
      {miniApp ? (
        <p>
          The mini app&apos;s pages send no page views. Each time the mini app opens, it sends Vercel Web Analytics
          one event: whether it opened in Farcaster or a web browser, and from where in Farcaster (for example a cast
          or a notification). The event carries nothing about your Farcaster account.
        </p>
      ) : (
        <p>
          This site uses Google Analytics and Vercel Web Analytics to count visits and see which pages are read. Google
          Analytics sets cookies; Vercel Web Analytics does not.
        </p>
      )}

      <h2 id="your-data">Your data</h2>
      <p>
        {miniApp ? null : "You follow tags in the Tagcaster mini app in Farcaster. "}When you follow a tag, the mini app
        signs you in with Farcaster, and Tagcaster stores:
      </p>
      <ul>
        <li>your Farcaster ID;</li>
        <li>the tags you follow, and when you followed each one;</li>
        <li>usage events: today only the time of your first follow, with no tag.</li>
      </ul>
      <p>
        Tagcaster uses this to show the tags you follow and, later, to send you notifications about them. The time of
        your first follow counts how many people have used following.
      </p>
      <p>
        This data is kept in Tagcaster&apos;s database (Neon, on Vercel). It is not public: it is not shown to anyone
        and not written onchain. To limit requests, a counter under your Farcaster ID is also kept for up to two
        minutes (Upstash Redis, on Vercel). Hashtags in your casts are separate: Tagcaster writes them onchain to ETS,
        where anyone can read them.
      </p>
      <p>
        Permission to send you notifications is held by your Farcaster client and by Neynar, the service Tagcaster uses
        to send them, not by Tagcaster&apos;s database. Tagcaster sends no notifications yet. To turn them off, turn off
        notifications for Tagcaster in your Farcaster client, or remove the mini app.
      </p>
      {miniApp ? (
        <>
          <p>
            Delete my data removes everything Tagcaster&apos;s database holds for your Farcaster ID, at once. It does
            not turn off notifications or remove records already onchain.
          </p>
          {deleteControl}
        </>
      ) : (
        <p>
          To delete it all, open Tagcaster in Farcaster and use Delete my data on its About page. Deletion is immediate.
        </p>
      )}

      <h2>Channel</h2>
      {channel ? (
        <p>
          Tagcaster writes through its ETS channel <span className={styles.mono}>{channel}</span>
          {channelLink ? (
            <>
              {" "}
              (<NewTabLink href={channelLink}>Tagscan</NewTabLink>)
            </>
          ) : null}
          .
        </p>
      ) : (
        <p>Tagcaster writes through its own ETS channel.</p>
      )}

      <h2 id="feedback">Feedback</h2>
      <ul>
        {REPO_PUBLIC ? (
          <li>
            <NewTabLink href={NEW_ISSUE_URL}>Report a bug or request a feature</NewTabLink> on GitHub
          </li>
        ) : null}
        <li>
          <NewTabLink href={FARCASTER_FEEDBACK_URL}>Cast to @tagcaster</NewTabLink> on Farcaster
        </li>
        <li>
          Email <a href={`mailto:${FEEDBACK_EMAIL}`}>{FEEDBACK_EMAIL}</a>
        </li>
      </ul>

      <h2>Links</h2>
      <ul>
        <li>
          <NewTabLink href={ETS_URL}>Ethereum Tag Service</NewTabLink>
        </li>
        {REPO_PUBLIC ? (
          <li>
            <NewTabLink href={REPO_URL}>Tagcaster source code</NewTabLink>
          </li>
        ) : null}
      </ul>
    </article>
  );
}
