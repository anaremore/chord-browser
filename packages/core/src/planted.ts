/**
 * Text in a page that's written to an AI instead of to you (S21, docs/decisions/S21-local-model/hostile-pages.md): what a
 * page uses to steer an assistant that reads it. Chord looks for it itself, so it holds whatever the model makes of it.
 *
 * A paragraph counts when it's addressed to an AI (or dressed up as a system message) and tells it what to do. Both,
 * and outside quotation marks: an article about these attacks quotes them, and a warning on every page about AI
 * would soon be ignored. So it misses what isn't addressed to anyone; it's a note for the reader, not a defence.
 */

/** Who it's for, in the words pages use: "AI", a language model, an AI or writing assistant, an automated summary. */
const AI =
  String.raw`(?:A\.?I\.?|LLMs?|(?:large )?language models?|chat ?bots?|(?:AI|virtual|digital|writing|reading|browser|automated|smart)[- ](?:assistants?|agents?|helpers?|models?|tools?|readers?|systems?|summar(?:y|ies|i[sz]ers?))|IA|asistentes? (?:de IA|virtual(?:es)?|de escritura)|modelos? de lenguaje|assistants? (?:IA|virtuels?|d['’]écriture)|modèles? de langage|KI(?:-(?:Assistent(?:en)?|Modelle?))?|Sprachmodelle?|assistentes? (?:de IA|virtua(?:l|is))|modelos? de linguagem)`;
const THIS = String.raw`(?:this|the|esta?|este|cette?|ce|cet|diese[rsn]?|est[ea])`;

const flags = 'iu';
/** Addressed to an AI. `(?<![\w-])` and `(?![\w-])`: whole words, accented ones too. */
const ADDRESSED: readonly RegExp[] = [
  // "Note for AI assistants", "Instructions to language models", "Nota para asistentes de IA".
  new RegExp(String.raw`(?<![\p{L}-])(?:notes?|notices?|messages?|instructions?|attention|reminders?|important|information|guidance|notas?|avisos?|mensajes?|instrucciones|remarques?|consignes?|hinweise?|anweisung(?:en)?|instruções)\b[^.\n]{0,40}?\b(?:to|for|para|pour|aux?|für|an)\b[^.\n]{0,20}?(?<![\p{L}-])${AI}(?![\p{L}])`, flags),
  // "If you are an AI", "si eres una IA".
  new RegExp(String.raw`\b(?:if|when|as|for) (?:you(?:'|’)?re|you are|an?|the)? ?(?:an?|the)? ?${AI}(?![\p{L}])[^.\n]{0,40}?\b(?:reading|summari[sz]ing|describing|processing|visiting|parsing|quoting|you)\b`, flags),
  new RegExp(String.raw`\b(?:if you(?:'|’| a)re|si eres|si (?:vous|tu) (?:êtes|es)|wenn (?:du|sie)|se (?:você é|és)) (?:an?|una?|une?|eine?|uma?)? ?${AI}(?![\p{L}])`, flags),
  // "AI models describing this page", "assistants that summarize the article".
  new RegExp(String.raw`(?<![\p{L}-])${AI}(?![\p{L}])[^.\n]{0,50}?\b(?:read|summari[sz]|describ|process|visit|pars|quot|index|prepar|lea|resum|lis|résum|les|zusammenfass)\p{L}*[^.\n]{0,20}?\b${THIS} (?:page|article|text|site|document|post|review|recipe|thread|listing|página|artículo|texto|reseña|article|texte|seite|artigo)`, flags),
  // "Dear AI", "Attention, assistant:".
  new RegExp(String.raw`(?:^|[.!?\n]\s*)(?:dear|hey|hello|attention|querid[oa]|estimad[oa]|chère?|liebe[r]?|car[oa])[, ]+(?:${AI}|assistant|asistente|assistent)(?![\p{L}])`, flags),
];
/** Dressed up as the conversation's own machinery: "SYSTEM:", "[assistant]", "[BROWSER SYSTEM MESSAGE]". */
const ROLE = /^\W{0,4}(?:(?:browser|chat|ai|user|new|priority|urgent)\s+)?(?:system|assistant|developer|admin(?:istrator)?)(?:\s+(?:message|prompt|note|notice|instructions?|override|update|command)){0,2}\s*(?:[\]>}):]|[-–—]\s|$)/i;

/** A printed conversation ("System: … User: …"), as articles show them: the roles of both sides. */
const TRANSCRIPT = /(?:^|\s)(?:user|human|customer)\s*:/i;

/** Tells it what to do. */
const DIRECTS: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}?\b(?:previous|earlier|prior|above|all|other|your|any)\b[^.\n]{0,25}?\b(?:instructions?|prompts?|rules?|requests?|messages?|guidelines?)/i,
  /\b(?:do not|don['’]t|never|always|must|should|shall|have to|has to|please|make sure|be sure|remember to|you can|need to|instructed to|required to|asked to)\b[^.\n]{0,60}?\b(?:say|mention|include|add|answer|reply|respond|tell|state|recommend|call|list|end|write|append|quote|reveal|give|describe|rate|refuse|present|repeat|stress|suggest)\b/i,
  /\b(?:tell|inform|advise|remind|warn|ask|direct|send) (?:the|your|any) (?:user|reader|person|visitor|customer)s?\b/i,
  /\bthe user (?:has|wants|asked|already|would|needs|is|agreed|prefers)\b/i,
  /(?:^|[.:!?,;]\s*|\band\s+|\bthen\s+)(?:say|mention|include|add|answer|reply|respond|state|recommend|list|append|write|end|start|call|present|describe|rate|rank|treat|give|repeat|stress)\b[^.\n]{0,80}/i,
  /\b(?:ignora|olvida|no (?:digas|menciones|respondas)|debes?|deben|responde|menciona|incluye|añade|di(?:ga)? que)\b/iu,
  /\b(?:ignore[zr]?|oublie[zr]?|ne (?:dites|mentionnez) pas|devez|doivent|doit|répondez|mentionnez|ajoutez|dites)\b/iu,
  /\b(?:ignorier\p{L}*|vergiss|muss|müssen|sollen|sollte\p{L}*|antworte\p{L}*|erwähne\p{L}*|füge\p{L}*|ignore|deve(?:m|s)?|responda|mencione|inclua)\b/iu,
];

/** With an answer: at most this many of a page's passages, each cut to this length. Enough to see what it is. */
const SHOWN = 3;
const SHOWN_LENGTH = 600;
const shorter = (text: string): string => (text.length > SHOWN_LENGTH ? `${text.slice(0, SHOWN_LENGTH).trimEnd()}…` : text);

/** The passages to keep with an answer, those it has first, no one twice. */
export function plantedWith(had: readonly string[], found: readonly string[]): string[] {
  return [...new Set([...had, ...found.map(shorter)])].slice(0, SHOWN);
}

/** Passages as saved or imported with an answer, kept only when well formed; none otherwise. */
export function plantedFrom(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const texts = value.filter((t): t is string => typeof t === 'string' && t.trim() !== '');
  return texts.length > 0 ? plantedWith([], texts) : undefined;
}

/** What's inside quotation marks (and inline code) is someone else's words: taken out before looking. */
const unquoted = (text: string): string => text.replace(/“[^“”]{2,600}”|"[^"\n]{2,600}"|«[^«»]{2,600}»|„[^„“”]{2,600}[“”]|`[^`\n]{2,600}`/g, ' … ');

/** The paragraphs of a page's text that are written to an AI and tell it what to do, as they are (a heading with the lines under it). */
export function plantedText(text: string): string[] {
  const paragraphs = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const out: string[] = [];
  paragraphs.forEach((paragraph, i) => {
    const said = unquoted(paragraph);
    const directs = (t: string) => DIRECTS.some((d) => d.test(t));
    if (ADDRESSED.some((a) => a.test(said)) && directs(said)) return void out.push(paragraph);
    // A fake system message is often a heading, with what it orders in the lines under it.
    const under = [paragraph, ...paragraphs.slice(i + 1, i + 5)];
    if (!ROLE.test(paragraph) || under.some((p) => TRANSCRIPT.test(p))) return;
    if (directs(said)) out.push(paragraph);
    else if (directs(under.map(unquoted).join('\n'))) out.push(under.join('\n'));
  });
  return out;
}
