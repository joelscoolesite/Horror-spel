const LINK = /https?:\/\/\S+/gi;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', euro: '€', laquo: '«', raquo: '»', copy: '©' };

export const decodeEntities = (text) =>
  text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (all, name) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? all;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });

export function htmlToText(html) {
  const text = html
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi, ' ')
    .replace(/<(br|\/p|\/div|\/tr|\/td|\/h[1-6]|\/li)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(text);
}

export function preview(text) {
  const clean = text
    .replace(LINK, '')
    .replace(/[\p{C}\u034f]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...clean].slice(0, 140).join('');
}

const CODE_WORD =
  /\b(code|codes|otp|pin|pincode|passcode|verification|verify|verificatie|verificatiecode|verifieer|bevestig\w*|confirm\w*|security|beveiligingscode|inlogcode|login|sign[- ]?in|one[- ]time|eenmalige?)\b/gi;
const DIGITS = /(?<![\w+€$£#.,/@&=-])(?:[A-Z]{1,3}-)?(\d{3}[ -]\d{3}|\d{4,8})(?![\w@%]|[.,/:-]\d)/g;
const MIXED = /(?<![\w+#/@&=.-])(?=[A-Z]*\d)(?=\d*[A-Z])[A-Z0-9]{5,8}(?![\w@])/g;

// Finds a login or verification code that stands close to a word like "code" or "verify".
export function findCode(subject, body) {
  const text = `${subject}\n${body.replace(LINK, ' ').slice(0, 6000)}`;
  const words = [...text.matchAll(CODE_WORD)].map((m) => [m.index, m.index + m[0].length]);
  let best = '';
  let bestDistance = 160;
  const consider = (code, start, end, penalty) => {
    for (const [from, to] of words) {
      // A code usually follows the word. Before it is possible, but less likely.
      const distance = (start >= to ? start - to : from >= end ? (from - end) * 2 : Infinity) + penalty;
      if (distance < bestDistance) [best, bestDistance] = [code, distance];
    }
  };
  for (const m of text.matchAll(DIGITS)) {
    if (/[€$£] $/.test(text.slice(0, m.index))) continue;
    const isYear = /^(19|20)\d\d$/.test(m[1]);
    consider(m[1].replace(/[ -]/, ''), m.index, m.index + m[0].length, isYear ? 100 : 0);
  }
  for (const m of text.matchAll(MIXED)) consider(m[0], m.index, m.index + m[0].length, 40);
  return best;
}
