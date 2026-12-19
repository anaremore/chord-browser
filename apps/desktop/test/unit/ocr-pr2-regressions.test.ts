/**
 * Regression tests for PR #1006: PasskeyBroker agent/popup handling,
 * DictationEngine.finish() during an active job, EffectsCompiler idle-cycle
 * restart counter, SyncService.putOff() deferring gone.effects, and
 * PasswordService.saveCandidate({ asNew: true }) insert-only behavior.
 */
import { EventEmitter } from 'node:events';
import type { NodeId, State } from '@chord/core';
import type { Session, WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

const frames = vi.hoisted(() => new Map<object, WebContents>());
const workers = vi.hoisted(() => ({ created: [] as (EventEmitter & { postMessage: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn>; unref: ReturnType<typeof vi.fn> })[] }));

vi.mock('electron', () => ({
  webContents: { fromFrame: (frame: object) => frames.get(frame) },
  app: { getPath: () => '/nowhere', getVersion: () => '0.0.0-test' },
  safeStorage: { isEncryptionAvailable: () => false },
  session: { fromPartition: () => ({}) },
}));

vi.mock('node:worker_threads', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  const { vi: v } = await import('vitest');
  class FakeWorker extends Emitter {
    postMessage = v.fn((req: { id: number }) => {
      this.emit('message', { id: req.id, ok: true, result: { css: '', removed: [] } });
    });
    terminate = v.fn(async () => {
      this.emit('exit', 0);
      return 0;
    });
    unref = v.fn();
    constructor() {
      super();
      workers.created.push(this);
    }
  }
  return { Worker: FakeWorker };
});

const { PasskeyBroker } = await import('../../src/main/passkeys');
const { DictationEngine } = await import('../../src/main/dictation/engine');
const { EffectsCompiler } = await import('../../src/main/effects/compiler');
const { SyncService } = await import('../../src/main/sync');
const { PasswordService } = await import('../../src/main/passwords/service');

afterEach(() => {
  vi.useRealTimers();
  frames.clear();
  workers.created.length = 0;
});

describe('PasskeyBroker (agent pages, popups, and tabs)', () => {
  function setup() {
    const broker = new PasskeyBroker();
    const ses = new EventEmitter();
    const agent = { isDestroyed: () => false } as WebContents;
    const popup = { isDestroyed: () => false } as WebContents;
    const tab = { isDestroyed: () => false } as WebContents;
    const fAgent = {};
    const fPopup = {};
    const fTab = {};
    frames.set(fAgent, agent);
    frames.set(fPopup, popup);
    frames.set(fTab, tab);
    const onChange = vi.fn();
    broker.connect({
      nodeFor: (c) => (c === tab ? ('n1' as NodeId) : undefined),
      isAgentPage: (c) => c === agent,
      onChange,
    });
    broker.attach(ses as unknown as Session);
    const ask = (frame: object, accounts: { credentialId: string; name: string; displayName: string }[]) => {
      const answered: (string | null | undefined)[] = [];
      ses.emit('select-webauthn-account', {}, { frame, relyingPartyId: 'example.com', accounts }, (id?: string | null) => answered.push(id));
      return answered;
    };
    return { broker, ask, fAgent, fPopup, fTab, onChange };
  }

  const one = [{ credentialId: 'c1', name: 'a@example.com', displayName: 'A' }];
  const two = [...one, { credentialId: 'c2', name: 'b@example.com', displayName: 'B' }];

  it('always declines agent pages, even for a single passkey', () => {
    const t = setup();
    expect(t.ask(t.fAgent, one)).toEqual([undefined]);
    expect(t.ask(t.fAgent, two)).toEqual([undefined]);
    expect(t.onChange).not.toHaveBeenCalled();
  });

  it('auto-selects a single passkey in popups/mini windows, and declines multi-account choosers there', () => {
    const t = setup();
    expect(t.ask(t.fPopup, one)).toEqual(['c1']);
    expect(t.ask(t.fPopup, two)).toEqual([undefined]);
  });

  it('auto-selects one passkey in a tab and queues a chooser for multiple passkeys', () => {
    const t = setup();
    expect(t.ask(t.fTab, one)).toEqual(['c1']);
    expect(t.ask(t.fTab, two)).toEqual([]);
    expect(t.broker.promptFor('n1' as NodeId)?.accounts).toHaveLength(2);
    expect(t.onChange).toHaveBeenCalledOnce();
  });
});

describe('DictationEngine.finish()', () => {
  it('does not call forget() on the live engine while another session’s job is in flight', () => {
    const forget = vi.fn();
    const engine = new DictationEngine(
      {
        start: (said) => {
          queueMicrotask(() => said({ says: 'ready' }));
          return { send: vi.fn(), forget, end: vi.fn() };
        },
        lowMemory: () => false,
        cant: vi.fn(),
        words: () => '',
      },
      'steps',
    );
    // Start a job for session 1 so this.job is active.
    void engine.write({ session: 1, piece: 0, samples: new Int16Array(160) }).catch(() => undefined);
    // Session 2 finishes with zero pieces: must not wipe session 1's in-flight worker state.
    engine.finish(2);
    expect(forget).not.toHaveBeenCalled();
    engine.cancel(1);
  });
});

describe('EffectsCompiler idle shutdown vs crashes', () => {
  it('survives more than 5 normal idle shutdowns without throwing, but stops after 5 crashes', async () => {
    vi.useFakeTimers();
    const compiler = new EffectsCompiler('/fake/worker.js');
    const parts = { host: 'example.com', presets: {}, hidden: [], css: '', cssOn: true, assistant: [], on: true };
    for (let i = 0; i < 7; i++) {
      await compiler.compile(parts as never);
      vi.advanceTimersByTime(31_000);
    }
    expect(workers.created.length).toBe(7);

    // Now simulate 5 unexpected crashes without idle resets: the 6th compile fails.
    for (let i = 0; i < 5; i++) {
      await compiler.compile(parts as never);
      workers.created.at(-1)!.emit('error', new Error('boom'));
    }
    await expect(compiler.compile(parts as never)).rejects.toThrow('Effects’ worker keeps stopping');
  });
});

describe('SyncService.putOff()', () => {
  it('defers remote gone.effects while a local write for that host is waiting', () => {
    const svc = new SyncService({
      data: { onPush: vi.fn(), waiting: (key: string) => key === 'effect:example.com' },
      state: () => ({ nodes: {}, chords: {}, windows: {}, syncUndo: [] }) as unknown as State,
      dispatch: vi.fn(),
      userData: '/nowhere',
      appVersion: '0.0.0-test',
      lastWindow: () => null,
      toast: vi.fn(),
      openSettings: vi.fn(),
      effects: { syncSites: vi.fn() } as never,
    } as never);
    const internals = svc as unknown as {
      putOff(apply: Record<string, unknown>, joining: boolean, later: Map<string, string>): { gone: { effects: string[] }; effects: { host: string }[] };
    };
    const later = new Map<string, string>();
    const filtered = internals.putOff(
      {
        chords: [],
        nodes: [],
        favorites: [],
        themes: [],
        routes: [],
        settings: null,
        effects: [],
        gone: { chords: [], nodes: [], favorites: [], routes: [], effects: ['example.com', 'other.com'] },
      },
      false,
      later,
    );
    expect(filtered.gone.effects).toEqual(['other.com']);
    expect(later.has('effect:example.com')).toBe(true);
  });
});

describe('PasswordService.saveCandidate({ asNew: true })', () => {
  it('inserts a new sign-in without replace even when the username already exists', async () => {
    const service = new PasswordService({} as never);
    const internals = service as unknown as {
      pageOf: () => { origin: string; site: string; private: boolean };
      installed: () => [];
      candidate: () => Promise<{ kind: 'update'; id: string }>;
      save: ReturnType<typeof vi.fn>;
    };
    internals.pageOf = () => ({ origin: 'https://example.com', site: 'example.com', private: false });
    internals.installed = () => [];
    internals.candidate = async () => ({ kind: 'update', id: 'existing-id' });
    internals.save = vi.fn(async () => ({ ok: true, id: 'new-id' }));

    const res = await service.saveCandidate({ origin: 'https://example.com', username: 'ann', password: 'new-password', chordId: null, asNew: true });
    expect(res).toEqual({ ok: true, id: 'new-id', kind: 'new' });
    expect(internals.save).toHaveBeenCalledOnce();
    expect(internals.save.mock.calls[0]![0]).not.toHaveProperty('replace');
  });
});
