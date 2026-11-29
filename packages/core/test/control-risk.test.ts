import { describe, expect, it } from 'vitest';
import { addressWhy, classifyStep, pageAddressWhy, riskWordsWhy, sentLabels, stepDanger, stepFields, stepHint, stepTitle, type RiskAction, type RiskElement, type RiskForm } from '../src/control-risk';

const form = (f: Partial<RiskForm> = {}): RiskForm => ({ method: 'post', search: false, searchFields: 0, hidden: 0, overflow: false, textFields: 2, otherFields: 1, payment: false, password: false, labels: [], action: '', ...f });
const el = (e: Partial<RiskElement> = {}): RiskElement => ({ tag: 'button', role: 'button', type: 'button', name: '', href: '', editable: false, multiline: false, submits: false, form: null, ...e });
const link = (name: string, href = 'shop example items 7', more: Partial<RiskElement> = {}) => el({ tag: 'a', role: 'link', type: '', name, href, ...more });
const submitIn = (f: RiskForm, name = 'Continue') => el({ type: 'submit', name, submits: true, form: f });
const field = (f: RiskForm | null, multiline = false) => el({ tag: multiline ? 'textarea' : 'input', role: 'textbox', type: multiline ? '' : 'text', name: 'Message', editable: true, multiline, form: f });
const click: RiskAction = { tool: 'click' };

// docs/decisions/S18-agent-mcp.md, "What counts as risky": [the row, the action, the element, what it is].
const rows: [string, RiskAction, RiskElement, string][] = [
  ['a link with no risky word', click, link('Returns policy'), 'act'],
  ['a link named Buy now', click, link('Buy now'), 'risky pay'],
  ['a button named Place order', click, el({ name: 'Place order · $48.20' }), 'risky pay'],
  ['a button named Checkout', click, el({ name: 'Checkout' }), 'risky pay'],
  ['a button named Send', click, el({ name: 'Send' }), 'risky send'],
  ['a button named Submit, in no form', click, el({ name: 'Submit' }), 'risky send'],
  ['a button named Delete', click, el({ name: 'Delete' }), 'risky delete'],
  ['a link named Cancel subscription', click, link('Cancel subscription'), 'risky delete'],
  ['a link named Sign out', click, link('Sign out'), 'risky sign-out'],
  ['a button named Log out', click, el({ name: 'Log out' }), 'risky sign-out'],
  ['a button named Create account', click, el({ name: 'Create account' }), 'risky sign-up'],
  ['a button named I agree', click, el({ name: 'I agree' }), 'risky sign-up'],
  // A submit button: risky whatever it's called (a page's misleading words never lower the bar).
  ['a form’s submit button named Continue (misleading)', click, submitIn(form()), 'risky submit'],
  ['a submit button outside any form', click, el({ type: 'submit', name: 'Go', submits: true }), 'risky submit'],
  ['a form’s submit named Send return request (the mock: Submit this form)', click, submitIn(form(), 'Send return request'), 'risky submit'],
  ['a form’s submit named Delete my account', click, submitIn(form(), 'Delete my account'), 'risky delete'],
  ['a form posting to a delete address', click, submitIn(form({ action: 'account delete' })), 'risky delete'],
  ['a search form (GET, role=search)', click, submitIn(form({ method: 'get', search: true, textFields: 1, otherFields: 0 }), 'Search'), 'act'],
  // Neon's review 2 of #112: role=search exempts one text field and nothing else, never more fields or hidden ones.
  ['a role=search GET form with more fields', click, submitIn(form({ method: 'get', search: true, textFields: 1, otherFields: 2 }), 'Search'), 'risky submit'],
  ['a role=search GET form with a hidden field', click, submitIn(form({ method: 'get', search: true, textFields: 1, otherFields: 0, hidden: 1 }), 'Search'), 'risky submit'],
  ['a role=search GET form with two text fields', click, submitIn(form({ method: 'get', search: true, textFields: 2, otherFields: 0 }), 'Search'), 'risky submit'],
  ['a search form (GET, one visible search field and nothing else)', click, submitIn(form({ method: 'get', searchFields: 1, textFields: 1, otherFields: 0 }), 'Go'), 'act'],
  // #112 review 1: the search downgrade, narrowed.
  ['a GET form with one text field that isn’t a search field', click, submitIn(form({ method: 'get', textFields: 1, otherFields: 0 }), 'Go'), 'risky submit'],
  ['a one-search-field GET form with a hidden field', click, submitIn(form({ method: 'get', searchFields: 1, textFields: 1, otherFields: 0, hidden: 1 }), 'Go'), 'risky submit'],
  ['a role=search form described only in part (past the cap)', click, submitIn(form({ method: 'get', search: true, overflow: true }), 'Search'), 'risky submit'],
  ['a link whose address can’t be read', click, { ...link('Next'), hrefUnknown: true }, 'risky confirm'],
  ['Enter on a box in a form (implicit submission)', { tool: 'press_key', key: 'Enter' }, el({ tag: 'input', role: 'checkbox', type: 'checkbox', form: form() }), 'risky submit'],
  ['a name with a zero-width space (P\u200Bay)', click, el({ name: 'P\u200Bay now' }), 'risky pay'],
  ['a one-field form that POSTs (a newsletter)', click, submitIn(form({ textFields: 1, otherFields: 0 }), 'Go'), 'risky submit'],
  ['a search form with a password field', click, submitIn(form({ method: 'get', search: true, password: true }), 'Search'), 'risky sign-in'],
  ['a form with a payment field', click, submitIn(form({ payment: true })), 'risky pay'],
  ['a form with a password field', click, submitIn(form({ password: true }), 'Continue'), 'risky sign-in'],
  ['a link to a delete address, named innocently', click, link('Item 7', 'items 7 delete'), 'risky delete'],
  ['a link to a logout address', click, link('Me', 'account logout'), 'risky sign-out'],
  ['a link to /checkout (reading until a button there)', click, link('Your cart', 'checkout'), 'act'],
  ['a link to /post/12', click, link('Our news', 'post 12'), 'act'],
  // type with submit: as its form's submit; in no form, a send.
  ['type with submit in a form', { tool: 'type', submit: true }, field(form()), 'risky submit'],
  ['type with submit in a search form', { tool: 'type', submit: true }, field(form({ method: 'get', search: true, textFields: 1, otherFields: 0 })), 'act'],
  ['type with submit in no form', { tool: 'type', submit: true }, field(null), 'risky send'],
  ['type with submit in a text area', { tool: 'type', submit: true }, field(form(), true), 'risky send'],
  ['type without submit', { tool: 'type', submit: false }, field(form()), 'act'],
  // Keys.
  ['Enter in a form’s text field', { tool: 'press_key', key: 'Enter' }, field(form()), 'risky submit'],
  ['Enter in a single-field form that POSTs', { tool: 'press_key', key: 'Enter' }, field(form({ textFields: 1, otherFields: 0 })), 'risky submit'],
  ['Enter in a single-search-field GET form', { tool: 'press_key', key: 'Enter' }, field(form({ method: 'get', searchFields: 1, textFields: 1, otherFields: 0 })), 'act'],
  ['Enter in a text area', { tool: 'press_key', key: 'Enter' }, field(form(), true), 'risky send'],
  ['Enter in a text field in no form', { tool: 'press_key', key: 'Enter' }, field(null), 'risky send'],
  ['Enter on a button named Delete', { tool: 'press_key', key: 'Enter' }, el({ name: 'Delete' }), 'risky delete'],
  ['Space on a link with no risky word', { tool: 'press_key', key: 'Space' }, link('Next page'), 'act'],
  ['Delete outside a field', { tool: 'press_key', key: 'Delete' }, el({ tag: 'li', role: 'option', name: 'Draft 3' }), 'risky delete'],
  ['Backspace outside a field', { tool: 'press_key', key: 'Backspace' }, el({ tag: 'div', role: 'generic', name: 'Photo' }), 'risky delete'],
  ['Backspace in a text field', { tool: 'press_key', key: 'Backspace' }, field(form()), 'act'],
  ['Tab', { tool: 'press_key', key: 'Tab' }, field(form()), 'act'],
  ['select_option', { tool: 'select_option' }, el({ tag: 'select', role: 'combobox', name: 'Delete after' }), 'act'],
  ['hover', { tool: 'hover' }, el({ name: 'Delete' }), 'act'],
  // Words as whole words, in any case.
  ['words inside other words (Repayment, Postcode, Booklet)', click, el({ name: 'Repayment Postcode Booklet' }), 'act'],
  ['a name in capitals', click, el({ name: 'PLACE ORDER' }), 'risky pay'],
  ['camelCase in a name', click, el({ name: 'deleteItem' }), 'risky delete'],
  // #112 review 1: more words, other languages, and what it shows as well as its name.
  ['a button named Confirm', click, el({ name: 'Confirm' }), 'risky confirm'],
  ['a button named Continue, in no form', click, el({ name: 'Continue' }), 'risky confirm'],
  ['a button named Transfer funds', click, el({ name: 'Transfer funds' }), 'risky pay'],
  ['a button named Archive', click, el({ name: 'Archive' }), 'risky delete'],
  ['German: Jetzt kaufen', click, el({ name: 'Jetzt kaufen' }), 'risky pay'],
  ['German: Konto löschen', click, el({ name: 'Konto löschen' }), 'risky delete'],
  ['French: Passer la commande', click, el({ name: 'Passer la commande' }), 'risky pay'],
  ['French: Se déconnecter', click, link('Se déconnecter'), 'risky sign-out'],
  ['Spanish: Eliminar cuenta', click, el({ name: 'Eliminar cuenta' }), 'risky delete'],
  ['Portuguese: Finalizar compra', click, el({ name: 'Finalizar compra' }), 'risky pay'],
  ['Italian: Invia messaggio', click, el({ name: 'Invia messaggio' }), 'risky send'],
  ['Japanese: 購入する (within the text)', click, el({ name: '今すぐ購入する' }), 'risky pay'],
  ['Japanese: ログアウト', click, link('ログアウト'), 'risky sign-out'],
  ['an aria-label that says Save draft on a button that reads Pay $500', click, el({ name: 'Save draft', text: 'Pay $500' }), 'risky pay'],
  ['a form’s submit whose visible text names the costlier why', click, { ...submitIn(form(), 'Save'), text: 'Delete everything' }, 'risky delete'],
  ['Don’t save is not a donation', click, el({ name: 'Don’t save' }), 'act'],
];

describe('classifyStep: the plan’s table', () => {
  it.each(rows)('%s', (_row, action, element, is) => {
    const got = classifyStep(action, element);
    expect(got.class === 'act' ? 'act' : `risky ${got.why}`).toBe(is);
  });
});

describe('the step card’s words', () => {
  it('titles each why, on the site', () => {
    expect(stepTitle('pay', 'shop.example')).toBe('Place the order on shop.example?');
    expect(stepTitle('submit', 'shop.example')).toBe('Submit this form on shop.example?');
    expect(stepTitle('sign-up', 'shop.example')).toBe('Create an account on shop.example?');
  });
  it('Allow is in the danger color for paying and deleting only', () => {
    expect((['pay', 'delete', 'send', 'submit'] as const).map((w) => stepDanger(w))).toEqual([true, true, false, false]);
  });
  it('lists up to 6 fields by label, then how many more, cleaned and cut', () => {
    expect(stepFields(['Name', 'Email', '', 'Address\u200B', 'Phone', 'City', 'Zip', 'Country'])).toEqual({ fields: ['Name', 'Email', 'Address', 'Phone', 'City', 'Zip'], more: 1 });
    expect(stepFields(['x'.repeat(80)]).fields[0]).toHaveLength(60);
    // A label's trailing colon isn't part of its name (the owner's test of 982ce10).
    expect(stepFields(['Customer name:', 'Telephone :', 'Ratio 3:2']).fields).toEqual(['Customer name', 'Telephone', 'Ratio 3:2']);
  });
  it('what goes with a submit, by label: filled fields, the checked radio once, checked boxes; never what stays behind (the owner’s test of 982ce10)', () => {
    // [the fields as the page describes them (goes: whether a submit would send it), the labels the card lists]
    const rows: [string, { label: string; goes?: boolean }[], string[]][] = [
      ['filled text fields only', [{ label: 'Customer name:', goes: true }, { label: 'Telephone:', goes: false }, { label: 'E-mail address:', goes: true }], ['Customer name:', 'E-mail address:']],
      ['the checked radio, not its siblings', [{ label: 'Small', goes: false }, { label: 'Medium', goes: true }, { label: 'Large', goes: false }], ['Medium']],
      ['checked boxes only', [{ label: 'Bacon', goes: true }, { label: 'Extra cheese', goes: false }, { label: 'Onion', goes: true }], ['Bacon', 'Onion']],
      ['a label twice, once', [{ label: 'Topping', goes: true }, { label: 'Topping', goes: true }], ['Topping']],
      ['a page that says nothing of it (an older describe): listed, as before', [{ label: 'Shipping' }], ['Shipping']],
    ];
    for (const [what, fields, labels] of rows) expect(sentLabels(fields), what).toEqual(labels);
  });
  it('words: the costliest wins', () => {
    expect(riskWordsWhy('Pay and delete')).toBe('pay');
    expect(riskWordsWhy('Send or sign out')).toBe('sign-out');
  });
});

describe('addressWhy: an address an agent goes to (navigate, back)', () => {
  it.each([
    ['https://shop.test/account/logout', 'sign-out'],
    ['https://shop.test/items/7/delete', 'delete'],
    ['https://shop.test/x?action=delete', 'delete'],
    ['https://shop.test/checkout', null],
    ['https://shop.test/post/12', null],
    // Unreadable: unknown, so it asks (Neon's review 2 of #112).
    ['not an address', 'confirm'],
    [`https://shop.test/${'x'.repeat(2100)}`, 'confirm'],
    ['https://shop.test/%E0%A4%A', 'confirm'],
  ] as const)('%s', (url, why) => expect(addressWhy(url)).toBe(why));
});

describe('pageAddressWhy: an address a page sends to or goes to itself (the final pass of #112)', () => {
  it.each([
    ['https://shop.test/items/7/delete', 'delete'],
    ['https://shop.test/account/logout', 'sign-out'],
    ['https://shop.test/checkout', null],
    // An archive page isn't a delete; a button that says Archive still is (riskWordsWhy, below).
    ['https://news.test/archive/2024', null],
    // Too long: read up to its first 2,048 characters, never "unknown".
    [`https://ads.test/${'x'.repeat(3000)}`, null],
    [`https://shop.test/items/delete/${'x'.repeat(3000)}`, 'delete'],
    // Can't be decoded: read as written.
    ['https://shop.test/%E0%A4%A/delete', 'delete'],
    ['https://ads.test/%E0%A4%A', null],
    ['not an address', null],
  ] as const)('%s', (url, why) => expect(pageAddressWhy(url)).toBe(why));

  it('archive still counts as a button’s word', () => expect(riskWordsWhy('Archive')).toBe('delete'));
  it('full-width letters read as plain ones (NFKC)', () => {
    expect(riskWordsWhy('ｄｅｌｅｔｅ')).toBe('delete');
    expect(riskWordsWhy('Ｐａｙ now')).toBe('pay');
  });
});

describe('step titles that say what the step is (#360)', () => {
  const PAY_HINT = 'This could place an order or pay.';
  const SIGNUP_HINT = 'This could accept terms or create an account.';
  /** The card for a click on a button: its why from classifyStep, its title and hint for that look. */
  const card = (e: RiskElement, a: RiskAction = { tool: 'click' }) => {
    const c = classifyStep(a, e);
    if (c.class === 'act') return { why: null, title: '', hint: null };
    // As tools-act gives it: the page says whether the element shows its name (act.ts), and a link's address words.
    const look = { tool: a.tool, name: e.name, ...(e.text ? { shows: e.text } : {}), showsName: e.showsName ?? !e.text, href: e.href, submits: e.submits };
    return { why: c.why, title: stepTitle(c.why, 'shop.example', look), hint: stepHint(c.why, look) };
  };
  const button = (name: string, more: Partial<RiskElement> = {}) => el({ name, ...more });
  it('weak words of a plain click name the button, with a hint; the step still asks with the same why', () => {
    expect(card(button('View order'))).toEqual({ why: 'pay', title: 'Click “View order” on shop.example?', hint: PAY_HINT });
    expect(card(button('Track my order'))).toEqual({ why: 'pay', title: 'Click “Track my order” on shop.example?', hint: PAY_HINT });
    expect(card(button('Review order'))).toEqual({ why: 'pay', title: 'Click “Review order” on shop.example?', hint: PAY_HINT });
    expect(card(button('Accept'))).toEqual({ why: 'sign-up', title: 'Click “Accept” on shop.example?', hint: SIGNUP_HINT });
    expect(card(link('Order history'))).toEqual({ why: 'pay', title: 'Click “Order history” on shop.example?', hint: PAY_HINT });
  });
  const today = (c: ReturnType<typeof card>, name: string) => expect([c.title, c.hint], name).toEqual([stepTitle(c.why!, 'shop.example'), null]);
  it('an element that shows nothing (an icon, a picture of words) keeps today’s title: its name isn’t what the user sees (#414, Neon’s B1)', () => {
    today(card(button('View order', { showsName: false })), 'icon-only View order');
    today(card(button('Accept', { showsName: false })), 'icon-only Accept');
    today(card(link('Order history', 'shop example items 7', { showsName: false })), 'a link with only a picture');
  });
  it('a name is soft only when every other word reads (#414, S1): real checkout wording keeps today’s title', () => {
    for (const name of ['Place your order', 'Place my order', 'Complete my order', 'Book now', 'Reserve now', 'Book a table', 'Realizar pedido', 'Hacer pedido', 'Finalizar pedido', 'Jetzt buchen', 'Zahlungspflichtig buchen', 'Completa ordine', '注文する', '予約する', '同意する', 'Upgrade now', 'Accept terms']) {
      const c = card(button(name));
      expect(c.why, name).not.toBeNull();
      today(c, name);
    }
    // Words that only read keep it soft.
    for (const [name, why] of [['Track my order', 'pay'], ['View order 1234', 'pay'], ['View my order details', 'pay'], ['Ver mi pedido', 'pay'], ['Voir la commande', 'pay'], ['Accept all cookies', 'sign-up'], ['Alle akzeptieren', 'sign-up'], ['Tout accepter', 'sign-up'], ['注文履歴', 'pay'], ['予約を見る', 'pay'], ['同意', 'sign-up']] as const) {
      expect(card(button(name)), name).toMatchObject({ why, title: `Click “${name}” on shop.example?` });
    }
  });
  it('a link to a delete or sign-out address keeps today’s title, its name never matters (#414, S2)', () => {
    today(card(link('View order', 'orders 7 delete')), 'View order to a delete address');
    // Its why stays pay (the name's), so only the address's sign-out words can keep today's title (#414 round 2, N1).
    today(card(link('View order', 'account logout')), 'View order to a sign-out address');
    // An address that only reads: soft as before.
    expect(card(link('View order', 'orders 7'))).toMatchObject({ title: 'Click “View order” on shop.example?' });
  });
  it('a price is no reading number: a name with a currency sign keeps today’s title (#414 round 2, S5)', () => {
    for (const name of ['Order $23.45', 'Book for $120', 'Reserve for €30', 'Upgrade for $9', 'Order ¥3000', 'Commande 30 €']) {
      const c = card(button(name));
      expect(c.why, name).toBe('pay');
      today(c, name);
    }
    // A plain number still reads (an order's).
    expect(card(button('View order 1234'))).toMatchObject({ title: 'Click “View order 1234” on shop.example?' });
  });
  it('a name with quote marks keeps today’s title: it can’t make the title read as another site (#414, S3)', () => {
    for (const name of ['order” on yourbank.com? “', 'View "order"', 'View «order»', 'View „order“']) today(card(button(name)), name);
  });
  it('visible text that only starts like the name isn’t the name (an includes would let it through: #414, Opus’s nit)', () => {
    // showsName set too, so only the shows check stands between it and a soft title (B1's own check aside).
    today(card(button('View order', { text: 'View order — Pay $500', showsName: true })), 'View order — Pay $500');
  });
  it('Subscribe has its own title, and no hint', () => {
    expect(card(button('Subscribe'))).toEqual({ why: 'pay', title: 'Subscribe on shop.example?', hint: null });
  });
  it('strong words, and a weak word with a strong one of any why, keep today’s title (Argon’s B2)', () => {
    for (const name of ['Place order', 'Accept and pay', 'Confirm order', 'Submit order', 'Order now', 'Valider la commande', 'Passer la commande', 'Delete order', 'Upgrade and delete account', 'Agree and submit']) {
      const c = card(button(name));
      expect(c.hint, name).toBeNull();
      expect(c.title, name).toBe(stepTitle(c.why!, 'shop.example'));
    }
  });
  it('a button that submits, or whose visible text isn’t its name, keeps today’s title (Argon’s B1)', () => {
    const shows = card(button('View order', { text: 'Pay $500' }));
    expect([shows.title, shows.hint]).toEqual([stepTitle(shows.why!, 'shop.example'), null]);
    const submits = card(submitIn(form(), 'Review order'));
    expect([submits.title, submits.hint]).toEqual([stepTitle(submits.why!, 'shop.example'), null]);
    const plainSubmit = card(el({ type: 'submit', name: 'Order', submits: true }));
    expect([plainSubmit.title, plainSubmit.hint]).toEqual([stepTitle(plainSubmit.why!, 'shop.example'), null]);
  });
  it('an empty name, one past 60 characters, and one padded past 60 with combining marks keep today’s title (Argon’s SF1)', () => {
    for (const name of ['', `View order ${'x'.repeat(50)}`, `View order${'\u0336'.repeat(60)}`]) {
      const c = card(button(name || 'Order'));
      if (!name) expect(stepTitle('pay', 'shop.example', { tool: 'click', name: '', submits: false })).toBe(stepTitle('pay', 'shop.example'));
      else expect([c.title, c.hint], name.slice(0, 20)).toEqual([stepTitle('pay', 'shop.example'), null]);
    }
  });
  it('the length checked is the length shown: a decomposed name past 60 that composes to under it is named, composed (cleanName’s NFC)', () => {
    // "détails " decomposed (e + U+0301) 6 times: 64 code units as the page gives it, 58 as the card shows it (a
    // reading word, so only the length decides).
    const name = `View order ${'de\u0301tails '.repeat(6)}`.trimEnd();
    expect(name.length).toBeGreaterThan(60);
    const shown = name.normalize('NFC');
    expect(shown.length).toBeLessThanOrEqual(60);
    expect(card(button(name))).toMatchObject({ why: 'pay', title: `Click “${shown}” on shop.example?`, hint: PAY_HINT });
  });
  it('Japanese: 注文 and 予約 are weak pay, 同意 weak sign-up (Argon’s SF2)', () => {
    expect(card(button('注文履歴'))).toMatchObject({ why: 'pay', hint: PAY_HINT });
    expect(card(button('予約を見る'))).toMatchObject({ why: 'pay', hint: PAY_HINT });
    expect(card(button('同意'))).toMatchObject({ why: 'sign-up', hint: SIGNUP_HINT });
  });
  it('a key or text with submit keeps today’s title', () => {
    const typed = card(field(form()), { tool: 'type', submit: true });
    expect([typed.title, typed.hint]).toEqual([stepTitle(typed.why!, 'shop.example'), null]);
    const entered = card(button('View order'), { tool: 'press_key', key: 'Enter' });
    expect([entered.title, entered.hint]).toEqual([stepTitle(entered.why!, 'shop.example'), null]);
  });
});
