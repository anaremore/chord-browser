/**
 * main/leave-again.ts' script, in a document of fakes (#144): what it takes for the page's own doing, which of a form's reads
 * was the one sent, and how each is done again. In a real page: leave-page.spec.ts.
 */
import { createContext, runInContext } from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';
import { LEAVE_AGAIN, LEAVE_WATCH, leaveTake, type LeaveTaken } from '../../src/main/leave-again';

type Listener = (event: never) => void;
/** Just enough of a document for the script, and a list of what it did. */
function page() {
  const did: string[] = [];
  const now = { at: 1_000_000 };
  const on: Record<string, Listener[]> = {};
  const listen = (where: string) => (name: string, listener: Listener) => void (on[where + name] ??= []).push(listener);
  class Node {
    children: Node[] = [];
    appendChild(child: Node) {
      this.children.push(child);
      return child;
    }
  }
  class Element extends Node {
    tag = '';
    attributes: Record<string, string> = {};
    getAttribute(name: string) {
      return this.attributes[name] ?? null;
    }
    attachShadow({ mode }: { mode: string }) {
      did.push(`shadow ${mode}`);
      const root = new Node();
      this.children.push(root);
      return root;
    }
    remove() {
      did.push(`removed ${this.tag}`);
    }
  }
  class HTMLElement extends Element {
    click() {
      const link = this as unknown as { href: string; rel: string; referrerPolicy: string; target: string };
      did.push(`clicked ${link.href} rel=${link.rel} policy=${link.referrerPolicy} target=${link.target}`);
    }
  }
  class HTMLAnchorElement extends HTMLElement {
    rel = '';
    referrerPolicy = '';
  }
  class HTMLAreaElement extends HTMLAnchorElement {}
  class HTMLFormElement extends HTMLElement {
    kind = 'application/x-www-form-urlencoded';
    get enctype() {
      return this.kind;
    }
    set enctype(kind: string) {
      this.kind = kind;
    }
    submit() {
      const fields = this.children.map((f) => f as unknown as { name: string; type?: string; value?: string; files?: string[] });
      did.push(`sent ${(this as unknown as { method: string }).method} ${(this as unknown as { action: string }).action} as ${this.kind} to ${(this as unknown as { target: string }).target}: ${fields.map((f) => `${f.name}=${f.type === 'file' ? `[${f.files!.join()}]` : f.value}`).join('&')}`);
    }
  }
  class Document {
    root = new Element();
    get documentElement() {
      return this.root;
    }
    createElement(tag: string) {
      const made = tag === 'form' ? new HTMLFormElement() : tag === 'a' ? new HTMLAnchorElement() : new HTMLElement();
      made.tag = tag;
      return made;
    }
  }
  const navigation = { addEventListener: listen('navigation '), traverseTo: (key: string) => void did.push(`traversed to ${key}`) };
  const location = {
    reload: () => void did.push('reloaded'),
    replace: (url: string) => void did.push(`replaced by ${url}`),
    set href(url: string) {
      did.push(`went to ${url}`);
    },
  };
  class DataTransfer {
    files: string[] = [];
    items = { add: (file: { name: string }) => void this.files.push(file.name) };
  }
  const context = createContext({ Node, Element, HTMLElement, HTMLAnchorElement, HTMLAreaElement, HTMLFormElement, Document, DataTransfer, document: new Document(), navigation, location, addEventListener: listen(''), Date: { now: () => now.at } });
  runInContext(LEAVE_WATCH, context);
  const fire = (name: string, event: object) => {
    for (const listener of on[name] ?? []) listener({ isTrusted: true, ...event } as never);
  };
  return {
    did,
    now,
    fire,
    /** The very event, as the page's has it: what becomes of it is seen. */
    fireSame: (name: string, event: object) => {
      for (const listener of on[name] ?? []) listener(event as never);
    },
    form: () => new HTMLFormElement(),
    button: (form: HTMLFormElement, attributes: Record<string, string> = {}) => Object.assign(new HTMLElement(), { form, attributes }),
    link: (rel: string, referrerPolicy: string) => Object.assign(new HTMLAnchorElement(), { rel, referrerPolicy }),
    /** What it set off, as \`navigate\` has it. */
    goes: (over: object = {}) =>
      fire('navigation navigate', { hashChange: false, downloadRequest: null, defaultPrevented: false, navigationType: 'push', formData: null, sourceElement: null, destination: { url: 'https://b.example/', key: 'k', sameDocument: false }, ...over }),
    take: () => runInContext(leaveTake(now.at), context) as LeaveTaken | null,
    again: () => void runInContext(LEAVE_AGAIN, context),
    watchAgain: () => void runInContext(LEAVE_WATCH, context),
  };
}

let t: ReturnType<typeof page>;
beforeEach(() => void (t = page()));

describe('what counts as the page’s doing', () => {
  it('nothing before it does anything; then what it did, for the moment Chromium asks about it', () => {
    expect(t.take()).toBeNull();
    t.again();
    expect(t.did).toEqual([]);
    t.goes();
    expect(t.take()).toEqual({ url: 'https://b.example/', moves: true });
    t.now.at += 1999;
    expect(t.take()).not.toBeNull();
    t.now.at += 1;
    expect(t.take()).toBeNull();
    t.again();
    expect(t.did).toEqual([]);
  });

  it.each([
    ['only to a part of itself', { hashChange: true }],
    ['a download', { downloadRequest: '' }],
    ['within the same document', { destination: { url: 'https://a.example/2', key: '', sameDocument: true } }],
    ['stopped by the page itself', { defaultPrevented: true }],
  ])('not: %s; and it ends what was before', (_what, over) => {
    t.goes();
    t.goes(over);
    expect(t.take()).toBeNull();
  });

  it('an event the page made up is nothing, and changes nothing', () => {
    t.goes({ isTrusted: false });
    expect(t.take()).toBeNull();
    t.goes();
    t.goes({ isTrusted: false, destination: { url: 'https://evil.example/', key: '', sameDocument: false } });
    expect(t.take()?.url).toBe('https://b.example/');
  });

  it('it moved within itself since: that’s over', () => {
    t.goes();
    t.fire('navigation currententrychange', {});
    expect(t.take()).toBeNull();
  });

  it('watched twice, it’s heard once', () => {
    t.watchAgain();
    t.goes();
    t.take();
    t.again();
    expect(t.did).toHaveLength(1);
  });
});

describe('done again', () => {
  it.each([
    ['a script', {}, 'went to https://b.example/', true],
    ['in its place', { navigationType: 'replace' }, 'replaced by https://b.example/', true],
    ['a reload', { navigationType: 'reload' }, 'reloaded', false],
    ['the Navigation API’s Back', { navigationType: 'traverse' }, 'traversed to k', false],
  ])('%s', (_what, over, done, moves) => {
    t.goes(over);
    expect(t.take()?.moves).toBe(moves);
    t.again();
    expect(t.did).toEqual([done]);
  });

  it('a link, with what it says of who sent you, and never in a new tab (a base target)', () => {
    t.goes({ sourceElement: t.link('noreferrer nofollow', 'origin') });
    t.take();
    t.again();
    expect(t.did).toEqual(['clicked https://b.example/ rel=noreferrer nofollow policy=origin target=_self']);
  });
});

describe('a form', () => {
  const post = (form: object, afresh: [string, unknown][] = [['afresh', '1']]) => t.goes({ formData: afresh, sourceElement: form, destination: { url: 'https://a.example/save', key: '', sameDocument: false } });
  const sent = () => {
    t.take();
    t.again();
    return t.did.find((line) => line.startsWith('sent'));
  };
  const submit = (over: object = {}) => ({ isTrusted: true, eventPhase: 0, defaultPrevented: false, submitter: null, ...over });

  it('is sent with what was read as it was submitted, not with what’s left of it a moment later', () => {
    const form = t.form();
    const button = t.button(form);
    const event = submit({ target: form, submitter: button, eventPhase: 3 });
    t.fire('submit', event);
    // The page's own look at it, as it's submitted and after: not what was sent.
    t.fire('formdata', { target: form, formData: [['page', 'during']] });
    expect(t.did).toEqual([]);
    const over = submit({ target: form, submitter: button });
    t.fire('submit', over);
    t.fire('formdata', { target: form, formData: [['words', 'hello'], ['go', 'publish']] });
    t.fire('formdata', { target: form, formData: [['page', 'after']] });
    post(button);
    expect(sent()).toBe('sent post https://a.example/save as application/x-www-form-urlencoded to _self: words=hello&go=publish');
    // Where the page's own listeners don't hear it, and gone after.
    expect(t.did.filter((line) => !line.startsWith('sent'))).toEqual(['shadow closed', 'removed div']);
  });

  it('read by the page while its submit is still going, then sent: the one after it’s over counts', () => {
    const form = t.form();
    const event = submit({ target: form, eventPhase: 2 });
    // The page's listener reads it as the event goes round; then it's over, and the browser reads it to send it.
    t.fireSame('submit', event);
    t.fire('formdata', { target: form, formData: [['page', 'during']] });
    event.eventPhase = 0;
    t.fire('formdata', { target: form, formData: [['words', 'sent']] });
    t.fire('formdata', { target: form, formData: [['page', 'after']] });
    post(form);
    expect(sent()).toContain(': words=sent');
  });

  it('read during its submit only, or stopped there and sent by the page’s script: the last read', () => {
    const form = t.form();
    t.fire('submit', submit({ target: form, defaultPrevented: true }));
    t.fire('formdata', { target: form, formData: [['checked', '1']] });
    t.fire('formdata', { target: form, formData: [['words', 'sent']] });
    post(form);
    expect(sent()).toContain(': words=sent');
  });

  it('with its button’s encoding, its files, and one left empty', () => {
    const form = t.form();
    t.fire('submit', submit({ target: form, submitter: t.button(form, { formenctype: 'multipart/form-data' }) }));
    t.fire('formdata', { target: form, formData: [['a', { name: 'notes.txt', size: 3 }], ['b', { name: '', size: 0 }], ['c', 'two\nlines']] });
    post(form);
    expect(sent()).toContain('as multipart/form-data to _self: a=[notes.txt]&b=[]&c=two\nlines');
  });

  it('never read, or a while ago: as the event has it', () => {
    const form = t.form();
    post(form);
    expect(sent()).toContain(': afresh=1');
    t.did.length = 0;
    t.fire('submit', submit({ target: form }));
    t.fire('formdata', { target: form, formData: [['old', '1']] });
    t.now.at += 1000;
    post(form);
    expect(sent()).toContain(': afresh=1');
  });

  it('events the page made up are nothing', () => {
    const form = t.form();
    t.fire('submit', { ...submit({ target: form }), isTrusted: false });
    t.fire('formdata', { target: form, formData: [['made', 'up']], isTrusted: false });
    post(form);
    expect(sent()).toContain(': afresh=1');
  });
});
