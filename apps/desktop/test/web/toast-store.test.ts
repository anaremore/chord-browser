/** The toasts a window keeps (renderer/shell/toast-store.ts): one that stays (#893) is never what gives way (#907, Neon's B1). */
import type { Toast } from '@chord/ipc';
import { describe, expect, it } from 'vitest';
import { createToastStore, trim } from '../../src/renderer/shell/toast-store';

const t = (id: string, stays = false): Toast => ({ id, message: id, ...(stays ? { stays: true } : {}) });

describe('the toasts a window keeps', () => {
  it('three at most, the newest; one that stays is never what gives way', () => {
    expect(trim([t('4'), t('3'), t('2'), t('1')]).map((x) => x.id)).toEqual(['4', '3', '2']);
    expect(trim([t('3'), t('2'), t('1'), t('u', true)]).map((x) => x.id)).toEqual(['3', '2', 'u']);
    expect(trim([t('5'), t('4'), t('u', true), t('3')]).map((x) => x.id)).toEqual(['5', '4', 'u']);
  });

  it('three tabs closed one after another under an update’s toast: it’s still there', () => {
    let show: (toast: Toast) => void = () => undefined;
    const store = createToastStore((listener) => ((show = listener), () => undefined));
    show(t('update:1', true));
    for (const id of ['closed:1', 'closed:2', 'closed:3']) show(t(id));
    expect(store.get().map((x) => x.id)).toEqual(['closed:3', 'closed:2', 'update:1']);
  });
});
