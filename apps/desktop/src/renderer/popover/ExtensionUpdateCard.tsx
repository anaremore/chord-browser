/**
 * An extension's update asks for more than you agreed to (#591; docs/decisions/S24-extension-permissions/mock.html): what's new in it, and
 * whether you want it. Or Chord doesn't know that you agreed to what it has (the record is lost, say): then it asks about that too, apart from
 * what's new. It opens from *Review* alone, so it has the keyboard, on *Keep the old version*.
 */
import type { AccessIcon, AccessLine } from '@chord/core/extension-access';
import type { ExtensionUpdateCard as Card } from '@chord/ipc';
import { AppWindow, Bell, CircleHelp, Globe, HardDrive, KeyRound, PanelTop, Puzzle, ShieldBan, Wrench, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { api } from './api';
import styles from './Popover.module.css';

const ICONS: Record<AccessIcon, LucideIcon> = {
  site: Globe,
  'sign-in': KeyRound,
  app: AppWindow,
  bell: Bell,
  tab: PanelTop,
  extension: Puzzle,
  block: ShieldBan,
  drive: HardDrive,
  tools: Wrench,
  unknown: CircleHelp,
};

function Line({ line }: { line: AccessLine }) {
  const [all, setAll] = useState(false);
  const Icon = ICONS[line.icon];
  return (
    <li>
      <Icon className={styles.accessGlyph} size={16} strokeWidth={1.75} aria-hidden />
      <div className={styles.accessText}>
        {line.text}
        {line.theirs !== null && (
          <>
            : <bdi className={styles.accessTheirs}>{line.theirs}</bdi>
          </>
        )}
        {line.rest.length > 0 && !all && (
          <>
            {' '}
            <button type="button" className={styles.accessMore} onClick={() => setAll(true)}>
              and {line.rest.length} more
            </button>
          </>
        )}
        {line.detail && <small>{line.detail}</small>}
        {all && (
          <>
            {/* It scrolls, so the keyboard can be in it. */}
            <ul className={styles.accessRest} tabIndex={0} aria-label="The others">
              {/* By place, too: two long ones can be cut to the same words. */}
              {line.rest.map((site, i) => (
                <li key={i}>{site}</li>
              ))}
            </ul>
            <button type="button" className={styles.accessMore} onClick={() => setAll(false)}>
              Show fewer
            </button>
          </>
        )}
      </div>
    </li>
  );
}

const Lines = ({ intro, lines }: { intro: string; lines: readonly AccessLine[] }) => (
  <>
    <p className={styles.accessIntro}>{intro}</p>
    <ul className={styles.accessList}>
      {/* By place: two can say the same, and a card's lines never change. */}
      {lines.map((line, i) => (
        <Line key={i} line={line} />
      ))}
    </ul>
  </>
);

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
      <div className={styles.accessHead}>
        {card.icon ? (
          <img className={styles.accessIcon} src={card.icon} alt="" />
        ) : (
          <span className={`${styles.accessIcon} ${styles.accessLetter}`} aria-hidden>
            {[...card.name][0]!.toLocaleUpperCase()}
          </span>
        )}
        <div>
          <p id={`${ids}-title`} className={styles.accessTitle}>
            <bdi className={styles.host}>{card.name}</bdi>’s update {lost ? 'needs your OK' : 'asks for more'}
          </p>
          <div id={`${ids}-note`} className={styles.accessNote}>
            {lost && <p>Chord doesn’t know what you’ve allowed it, so it asks about all of it</p>}
            <p>It keeps working as it is until you choose</p>
            <p>It won’t get updates, including security fixes, until you allow this</p>
          </div>
        </div>
      </div>
      {/* It can scroll, so the keyboard can be in it. */}
      <div className={styles.accessAll} role="group" aria-label="What it asks for" tabIndex={0}>
        {lost && <Lines intro="It can already:" lines={card.already} />}
        {card.lines.length > 0 && <Lines intro="It would also be able to:" lines={card.lines} />}
      </div>
      <div className={styles.actions}>
        <button type="button" className={styles.secondary} onClick={() => respond(true)}>
          Update
        </button>
        <button ref={keep} type="button" className={styles.primary} onClick={() => respond(false)}>
          Keep the old version
        </button>
      </div>
    </div>
  );
}
