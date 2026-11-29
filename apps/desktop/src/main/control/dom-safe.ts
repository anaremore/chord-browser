/**
 * DOM reads a page can't shadow (#463). A form's named controls shadow the form element's own properties (DOM
 * clobbering: `<form><input name=childNodes></form>` makes `form.childNodes` that input), whatever world reads it. So the
 * page scripts' walks read the properties and call the methods that a page could use to hide itself through the
 * prototypes, captured once in Chord's world, never off the element. Plain JavaScript, as the scripts are; `var`, so a
 * script that has it twice (FORM_LIB and TEXT_LIB together) is fine.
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
  var domType = function (n) { return DOM_NODE_TYPE.call(n); };
  var domParent = function (n) { return DOM_PARENT_NODE.call(n); };
  // An element that isn't an HTML one (an SVG element) has no hidden: as reading it off one gives (undefined).
  var domHidden = function (el) { try { return DOM_HIDDEN.call(el); } catch (e) { return undefined; } };
  var domAttr = function (el, name) { return DOM_GET_ATTRIBUTE.call(el, name); };
  var domHas = function (el, name) { return DOM_HAS_ATTRIBUTE.call(el, name); };
  var domClosest = function (el, selector) { return DOM_CLOSEST.call(el, selector); };
  var domMatches = function (el, selector) { return DOM_MATCHES.call(el, selector); };
  var domRect = function (el) { return DOM_RECT.call(el); };
  // querySelector(All) on an element, a document or a shadow root (a fragment), each by its own prototype's.
  var DOM_QS = [Element.prototype.querySelector, Document.prototype.querySelector, DocumentFragment.prototype.querySelector];
  var DOM_QSA = [Element.prototype.querySelectorAll, Document.prototype.querySelectorAll, DocumentFragment.prototype.querySelectorAll];
  var domKind = function (n) { var t = domType(n); return t === 9 ? 1 : t === 11 ? 2 : 0; };
  var domQuery = function (n, selector) { return DOM_QS[domKind(n)].call(n, selector); };
  var domQueryAll = function (n, selector) { return DOM_QSA[domKind(n)].call(n, selector); };
`;
