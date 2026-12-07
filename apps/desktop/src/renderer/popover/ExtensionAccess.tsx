/** What an extension asks for, as its cards show it (#591; docs/decisions/S24-extension-permissions/mock.html): the words are core's extension-access.ts's. */
import type { AccessIcon, AccessLine } from '@chord/core/extension-access';
import { AppWindow, Bell, CircleHelp, Globe, HardDrive, KeyRound, PanelTop, Puzzle, ShieldBan, Wrench, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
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

export const Lines = ({ intro, lines }: { intro?: string; lines: readonly AccessLine[] }) => (
  <>
    {intro !== undefined && <p className={styles.accessIntro}>{intro}</p>}
    <ul className={styles.accessList}>
      {/* By place: two can say the same, and a card's lines never change. */}
      {lines.map((line, i) => (
        <Line key={i} line={line} />
      ))}
    </ul>
  </>
);

/** The card's first lines, beside its icon or its first letter. */
export function AccessHead({ card, children }: { card: { name: string; icon: string | null }; children: ReactNode }) {
  return (
    <div className={styles.accessHead}>
      {card.icon ? (
        <img className={styles.accessIcon} src={card.icon} alt="" />
      ) : (
        <span className={`${styles.accessIcon} ${styles.accessLetter}`} aria-hidden>
          {[...card.name][0]!.toLocaleUpperCase()}
        </span>
      )}
      <div>{children}</div>
    </div>
  );
}

/** Its lists. They can scroll, so the keyboard can be in them. */
export const AccessLists = ({ children }: { children: ReactNode }) => (
  <div className={styles.accessAll} role="group" aria-label="What it asks for" tabIndex={0}>
    {children}
  </div>
);
