/**
 * #360: the step cards' new titles change no gate. Every word of RISK_WORDS (and the strong phrases #360 adds), in
 * every shape a step comes in, is classified as main classified it before #360: the class, the why, and the red Allow.
 * The table is main's, frozen (risk-frozen.json, written once from main's code at 8849afaf, before any change), never recomputed.
 */
import { describe, expect, it } from 'vitest';
import frozen from './risk-frozen.json';
import { RISK_WORDS, classifyStep, stepDanger, stepHint, stepTitle, type RiskAction, type RiskElement, type RiskForm } from '../src/control-risk';

/** The strong pay phrases #360 adds (Argon's B2): in the table from main too, so main's answer for them is pinned. */
const ADDED = ['confirm order', 'submit order', 'order now', 'passer commande', 'passer la commande'];

const form = (f: Partial<RiskForm> = {}): RiskForm => ({ method: 'post', search: false, searchFields: 0, hidden: 0, overflow: false, textFields: 2, otherFields: 1, payment: false, password: false, labels: [], action: '', ...f });
const el = (e: Partial<RiskElement> = {}): RiskElement => ({ tag: 'button', role: 'button', type: 'button', name: '', href: '', editable: false, multiline: false, submits: false, form: null, ...e });
const link = (name: string, href = 'shop example items 7') => el({ tag: 'a', role: 'link', type: '', name, href });
const submitIn = (f: RiskForm, name: string) => el({ type: 'submit', name, submits: true, form: f });
const field = (f: RiskForm | null) => el({ tag: 'input', role: 'textbox', type: 'text', name: 'Message', editable: true, multiline: false, form: f });

/** Each shape a step with the word comes in (Argon's SF3). */
const shapes = (w: string): [string, RiskAction, RiskElement][] => [
  ['button by name', { tool: 'click' }, el({ name: w })],
  ['button by visible text', { tool: 'click' }, el({ name: 'Go', text: w })],
  ['link by name', { tool: 'click' }, link(w)],
  ['link by address', { tool: 'click' }, link('Go', w)],
  ['submit by name', { tool: 'click' }, submitIn(form(), w)],
  ['submit by form action', { tool: 'click' }, submitIn(form({ action: w }), 'Go')],
  ['type without submit', { tool: 'type', submit: false }, field(form({ action: w }))],
  ['type with submit', { tool: 'type', submit: true }, field(form({ action: w }))],
  ['Enter in a form', { tool: 'press_key', key: 'Enter' }, field(form({ action: w }))],
  ['Enter on a button', { tool: 'press_key', key: 'Enter' }, el({ name: w })],
  ['Space on a button', { tool: 'press_key', key: 'Space' }, el({ name: w })],
  ['select_option', { tool: 'select_option' }, el({ tag: 'select', role: 'combobox', type: '', name: w })],
  ['hover', { tool: 'hover' }, el({ name: w })],
];

const words = (): string[] => [...new Set([...Object.values(RISK_WORDS).flat(), ...ADDED])].sort();
const answer = (a: RiskAction, e: RiskElement) => {
  const c = classifyStep(a, e);
  return c.class === 'act' ? 'act' : `risky ${c.why}${stepDanger(c.why) ? ' danger' : ''}`;
};
const table = () => Object.fromEntries(words().flatMap((w) => shapes(w).map(([shape, a, e]) => [`${w} · ${shape}`, answer(a, e)])));

describe('the gate doesn’t change (#360)', () => {
  it('every word in every shape is classified as on main: class, why and the red Allow', () => {
    const now = table();
    expect(Object.keys(frozen).length).toBeGreaterThan(1000);
    // Every word and shape of today is in main's table, and each answers as there.
    expect(Object.keys(now).sort()).toEqual(Object.keys(frozen).sort());
    for (const [key, was] of Object.entries(frozen as Record<string, string>)) expect(now[key], key).toBe(was);
  });

  it('titles and hints change only for a soft click on weak or Subscribe words: every strong word, in every shape, keeps today’s title and no hint', () => {
    const weak = new Set(['order', 'book', 'reserve', 'upgrade', 'commande', 'pedido', 'ordine', 'buchen', 'reservieren', 'réserver', 'reservar', 'prenota', '注文', '予約', 'accept', 'agree', 'akzeptieren', 'zustimmen', 'accepter', 'aceptar', 'aceitar', 'accetta', '同意', 'subscribe', 'abonnieren', 'abonner', 'suscribirse', 'suscribir', 'assinar', 'abbonati']);
    for (const w of words()) {
      for (const [shape, a, e] of shapes(w)) {
        const c = classifyStep(a, e);
        if (c.class === 'act') continue;
        // As tools-act gives it (#414: whether it shows its name, its address's words).
        const look = { tool: a.tool, name: e.name, ...(e.text ? { shows: e.text } : {}), showsName: !e.text, href: e.href, submits: e.submits };
        const plain = stepTitle(c.why, 'shop.example');
        const soft = stepTitle(c.why, 'shop.example', look) !== plain || stepHint(c.why, look) !== null;
        // Softened only where the word is weak (or Subscribe's), it's a click on its own name, and it doesn't submit.
        if (soft) expect(weak.has(w) && a.tool === 'click' && !e.submits && !e.text && e.name === w, `${w} · ${shape}`).toBe(true);
      }
    }
  });
});
