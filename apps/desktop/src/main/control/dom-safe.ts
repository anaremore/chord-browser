/**
 * DOM reads a page can't shadow (#463). A form's named controls shadow the form element's own properties (DOM
 * clobbering: `<form><input name=childNodes></form>` makes `form.childNodes` that input), whatever world reads it. So the
 * page scripts' walks read the properties and call the methods that a page could use to hide itself through the
 * prototypes, captured once in Chord's world, never off the element. Plain JavaScript, as the scripts are; `var`, so a
 * script that has it twice is fine, though each is sent with it once (#472).
 */
export const DOM_LIB = String.raw`
  var DOM_GET = function (proto, name) { return Object.getOwnPropertyDescriptor(proto, name).get; };
  var DOM_CHILD_NODES = DOM_GET(Node.prototype, 'childNodes');
  var DOM_NODE_TYPE = DOM_GET(Node.prototype, 'nodeType');
  var DOM_PARENT_NODE = DOM_GET(Node.prototype, 'parentNode');
  var DOM_HIDDEN = DOM_GET(HTMLElement.prototype, 'hidden');
  var DOM_GET_ATTRIBUTE = Element.prototype.getAttribute;
  var DOM_HAS_ATTRIBUTE = Element.prototype.hasAttribute;
  var DOM_CLOSEST = Element.prototype.closest;
  var DOM_MATCHES = Element.prototype.matches;
  var DOM_RECT = Element.prototype.getBoundingClientRect;
  var domKids = function (n) { return DOM_CHILD_NODES.call(n); };
  // The last node asked about, and what never changes on it (its type, tag and namespace; #472 round 2, #502): a walk
  // asks several helpers about one element in a row, so each read is one comparison, never the getters again. The
  // check is inline in each reader (no call when it's the same node), and the namespace is read only when asked.
  var DOM_SEEN = null;
  var DOM_SEEN_TYPE = 0;
  var DOM_SEEN_LOCAL;
  var DOM_SEEN_HTML = null;
  var domSee = function (n) {
    var t = DOM_NODE_TYPE.call(n);
    DOM_SEEN = n;
    DOM_SEEN_TYPE = t;
    DOM_SEEN_LOCAL = t === 1 ? DOM_LOCAL_NAME.call(n) : undefined;
    DOM_SEEN_HTML = t === 1 ? null : false;
  };
  var domType = function (n) { if (n !== DOM_SEEN || n === null) domSee(n); return DOM_SEEN_TYPE; };
  var domParent = function (n) { return DOM_PARENT_NODE.call(n); };
  // An HTML element, by its namespace through the getter (#472 B1: never a try/catch per element, 2.6–3.6 µs each on SVG).
  var DOM_HTML = 'http://www.w3.org/1999/xhtml';
  var DOM_NAMESPACE = DOM_GET(Element.prototype, 'namespaceURI');
  var domIsHtml = function (n) {
    if (n !== DOM_SEEN || n === null) domSee(n);
    if (DOM_SEEN_HTML === null) DOM_SEEN_HTML = DOM_NAMESPACE.call(n) === DOM_HTML;
    return DOM_SEEN_HTML;
  };
  // What an element that isn't an HTML one (an SVG element) gives for these off itself: undefined.
  var domHidden = function (el) { return domIsHtml(el) ? DOM_HIDDEN.call(el) : undefined; };
  var DOM_EDITABLE = DOM_GET(HTMLElement.prototype, 'isContentEditable');
  var domEditable = function (el) { return domIsHtml(el) ? DOM_EDITABLE.call(el) : undefined; };
  var DOM_INNER_TEXT = DOM_GET(HTMLElement.prototype, 'innerText');
  var domInnerText = function (el) { return domIsHtml(el) ? DOM_INNER_TEXT.call(el) : undefined; };
  // The tree, up and across (#472 B3, S4): never a form's named control in place of its parent or siblings.
  var DOM_PARENT_ELEMENT = DOM_GET(Node.prototype, 'parentElement');
  var DOM_FIRST_CHILD = DOM_GET(Node.prototype, 'firstChild');
  var DOM_NEXT_SIBLING = DOM_GET(Node.prototype, 'nextSibling');
  var DOM_PREVIOUS_ELEMENT = DOM_GET(Element.prototype, 'previousElementSibling');
  var DOM_TEXT_CONTENT = DOM_GET(Node.prototype, 'textContent');
  var DOM_ATTRIBUTES = DOM_GET(Element.prototype, 'attributes');
  var DOM_LOCAL_NAME = DOM_GET(Element.prototype, 'localName');
  var DOM_SHADOW_ROOT = DOM_GET(Element.prototype, 'shadowRoot');
  var DOM_OWNER_DOCUMENT = DOM_GET(Node.prototype, 'ownerDocument');
  var DOM_CONNECTED = DOM_GET(Node.prototype, 'isConnected');
  var DOM_ROOT_NODE = Node.prototype.getRootNode;
  var DOM_CONTAINS = Node.prototype.contains;
  var DOM_CHECK_VISIBILITY = Element.prototype.checkVisibility;
  var domParentEl = function (n) { return DOM_PARENT_ELEMENT.call(n); };
  var domFirst = function (n) { return DOM_FIRST_CHILD.call(n); };
  var domNext = function (n) { return DOM_NEXT_SIBLING.call(n); };
  var domPrevEl = function (el) { return DOM_PREVIOUS_ELEMENT.call(el); };
  var domText = function (n) { return DOM_TEXT_CONTENT.call(n); };
  var domAttrs = function (el) { return DOM_ATTRIBUTES.call(el); };
  // Off a node that isn't an element (a text node, a shadow root, a document), as reading it off one gives: undefined.
  var domLocal = function (n) { if (n !== DOM_SEEN || n === null) domSee(n); return DOM_SEEN_LOCAL; };
  var domShadow = function (n) { if (n !== DOM_SEEN || n === null) domSee(n); return DOM_SEEN_TYPE === 1 ? DOM_SHADOW_ROOT.call(n) : undefined; };
  // A ref's own document and whether it's still in one (a ref can be a form: never its named control).
  var domDoc = function (n) { return DOM_OWNER_DOCUMENT.call(n); };
  var domConnected = function (n) { return DOM_CONNECTED.call(n); };
  var domRoot = function (n, options) { return DOM_ROOT_NODE.call(n, options); };
  var domContains = function (n, other) { return DOM_CONTAINS.call(n, other); };
  var domCheckVisible = function (el, options) { return DOM_CHECK_VISIBILITY.call(el, options); };
  var domAttr = function (el, name) { return DOM_GET_ATTRIBUTE.call(el, name); };
  var domHas = function (el, name) { return DOM_HAS_ATTRIBUTE.call(el, name); };
  var domClosest = function (el, selector) { return DOM_CLOSEST.call(el, selector); };
  var domMatches = function (el, selector) { return DOM_MATCHES.call(el, selector); };
  var domRect = function (el) { return DOM_RECT.call(el); };
  // What an action does to its element (#472 round 2: a clickable form whose control is named focus, scrollIntoView,
  // animate or dispatchEvent is still focused, scrolled to, ringed and told). Focus is HTMLElement's for an HTML
  // element; any other kind (SVG, MathML) is never a form, so its own.
  var DOM_FOCUS = HTMLElement.prototype.focus;
  var DOM_DISPATCH = EventTarget.prototype.dispatchEvent;
  var DOM_SCROLL_INTO_VIEW = Element.prototype.scrollIntoView;
  var DOM_ANIMATE = Element.prototype.animate;
  var domFocus = function (el, options) { return domIsHtml(el) ? DOM_FOCUS.call(el, options) : el.focus(options); };
  var domDispatch = function (n, event) { return DOM_DISPATCH.call(n, event); };
  var domScrollTo = function (el, options) { return DOM_SCROLL_INTO_VIEW.call(el, options); };
  var domAnimate = function (el, frames, options) { return DOM_ANIMATE.call(el, frames, options); };
  // querySelector(All) on an element, a document or a shadow root (a fragment), each by its own prototype's.
  var DOM_QS = [Element.prototype.querySelector, Document.prototype.querySelector, DocumentFragment.prototype.querySelector];
  var DOM_QSA = [Element.prototype.querySelectorAll, Document.prototype.querySelectorAll, DocumentFragment.prototype.querySelectorAll];
  var domKind = function (n) { var t = domType(n); return t === 9 ? 1 : t === 11 ? 2 : 0; };
  var domQuery = function (n, selector) { return DOM_QS[domKind(n)].call(n, selector); };
  var domQueryAll = function (n, selector) { return DOM_QSA[domKind(n)].call(n, selector); };
`;
