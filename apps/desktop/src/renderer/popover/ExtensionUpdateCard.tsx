/**
 * An extension's update asks for more than you agreed to (#591; docs/decisions/S24-extension-permissions/mock.html): what's new in it, and
 * whether you want it. Or Chord doesn't know that you agreed to what it has (the record is lost, say): then it asks about that too, apart from
 * what's new. It opens from *Review* alone, so it has the keyboard, on *Keep the old version*.
 */
import type { ExtensionUpdateCard as Card } from '@chord/ipc';
import { useEffect, useId, useRef } from 'react';
import { api } from './api';
import { AccessHead, AccessLists, Lines } from './ExtensionAccess';
import styles from './Popover.module.css';

export function ExtensionUpdateCard({ card }: { card: Card }) {
  const ids = useId();
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => keep.current?.focus(), []);
  const lost = card.already.length > 0;
  const respond = (update: boolean) => void api.extensionUpdate.respond(card.id, update);
  return (
    <div
      className={styles.card}
      role="alertdialog"
      aria-labelledby={`${ids}-title`}
      aria-describedby={`${ids}-note`}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          respond(false);
        }
        // Held since *Review*: that was the answer to another question.
        if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
      }}
    >
      <AccessHead card={card}>
        <p id={`${ids}-title`} className={styles.accessTitle}>
          <bdi className={styles.host}>{card.name}</bdi>’s update {lost ? 'needs your OK' : 'asks for more'}
        </p>
        <div id={`${ids}-note`} className={styles.accessNote}>
          {lost && <p>Chord doesn’t know what you’ve allowed it, so it asks about all of it</p>}
          <p>It keeps working as it is until you choose</p>
          <p>It won’t get updates, including security fixes, until you allow this</p>
        </div>
      </AccessHead>
      <AccessLists>
        {lost && <Lines intro="It can already:" lines={card.already} />}
        {card.lines.length > 0 && <Lines intro="It would also be able to:" lines={card.lines} />}
      </AccessLists>
      <div className={styles.actions}>
        <button type="button" className={styles.secondary} onClick={() => respond(true)}>
          Update
        </button>
        {/* It changes nothing, as Esc doesn't: it works at once, as Cancel does (data-cancel, #797). */}
        <button ref={keep} type="button" className={styles.primary} data-cancel onClick={() => respond(false)}>
          Keep the old version
        </button>
      </div>
    </div>
  );
}
