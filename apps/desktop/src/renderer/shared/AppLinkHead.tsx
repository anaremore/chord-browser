/**
 * A link that opens another program (#712): the head of its card, whose it is and what would open, or that nothing does. The
 * popover's card and a mini window's (#904) both show it, so the words and the app's icon (or its letter) are the same in each.
 */
import type { AppLinkPrompt } from '@chord/ipc';
import styles from './AppLinkHead.module.css';

/** What the card asks, in one line: its name, and what's announced. */
export const appLinkAsks = ({ program, site }: AppLinkPrompt): string =>
  program === null ? 'No app opens this link' : site === null ? `Open ${program}?` : `Open ${program}? ${site} wants to open this app.`;

/** `className`: the card's own room around it. `ids`: for the card's `aria-labelledby` and `aria-describedby`, where it uses them. */
export function AppLinkHead({ prompt, className, ids }: { prompt: AppLinkPrompt; className?: string; ids?: { title: string; text: string } }) {
  const { program, site, kind } = prompt;
  if (program === null)
    return (
      <div className={className}>
        <h2 id={ids?.title} className={styles.title}>
          No app opens this link
        </h2>
        <p id={ids?.text} className={styles.who} dir="auto">
          {site === null ? (
            <>No app on this computer handles “{kind}” links.</>
          ) : (
            <>
              <bdi className={styles.host}>{site}</bdi> tried to open a “{kind}” link, and no app on this computer handles those.
            </>
          )}
        </p>
      </div>
    );
  return (
    <div className={`${styles.head} ${className ?? ''}`}>
      {prompt.icon ? (
        <img className={styles.icon} src={prompt.icon} alt="" />
      ) : (
        <span className={`${styles.icon} ${styles.letter}`} aria-hidden>
          {[...program][0]!.toLocaleUpperCase()}
        </span>
      )}
      <div>
        <h2 id={ids?.title} className={styles.title}>
          Open <bdi>{program}</bdi>?
        </h2>
        <p id={ids?.text} className={styles.who} dir="auto">
          {site === null ? (
            'You entered this address.'
          ) : (
            <>
              <bdi className={styles.host}>{site}</bdi> wants to open this app.
            </>
          )}
        </p>
      </div>
    </div>
  );
}

/** The card's yes: *Open Zoom*, the app's name cut short with an ellipsis if it's long, in the popover's card and a mini window's. */
export function AppLinkOpenLabel({ program }: { program: string }) {
  return (
    <span className={styles.name}>
      Open <bdi>{program}</bdi>
    </span>
  );
}
