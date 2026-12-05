/**
 * A downloaded update, ready to restart into (#893): in the sidebar's footer until Chord restarts, so a toast that went isn't the end
 * of it. Every window has it, a new one too. Its look is the owner's to choose; it's this one component, so it changes here alone.
 */
import type { UpdateReady as Ready } from '@chord/ipc';
import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from './api';
import styles from './App.module.css';

export function UpdateReady() {
  const [ready, setReady] = useState<Ready | null>(null);
  useEffect(() => {
    let later = false;
    const off = api.updates.onReady((next) => {
      later = true;
      setReady(next);
    });
    void api.updates.ready().then((now) => {
      if (!later) setReady(now);
    });
    return off;
  }, []);
  if (!ready) return null;
  return (
    <button type="button" className={styles.iconButton} aria-label={`Restart to update: ${ready.name} is ready`} title={`${ready.name} is ready. Restart to update`} onClick={() => void api.updates.restart()}>
      <RefreshCw size={16} strokeWidth={1.75} />
    </button>
  );
}
