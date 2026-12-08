/**
 * Customer language detection: Sinhala (script), English, and Singlish
 * (Sinhala written in Latin letters, usually mixed with English).
 *
 * Heuristic and deterministic: Sinhala script share, then a lexicon of common
 * romanized Sinhala words and verb endings. The AI model also reports the
 * language it answered in, which is recorded but never overrides a confident
 * heuristic result.
 */
export const LANGUAGES = ["en", "si", "singlish"] as const;
export type Language = (typeof LANGUAGES)[number];

export type LanguageDetection = {
  language: Language | "unknown";
  /** 0–1. Below 0.5 callers should fall back to the conversation or workspace default. */
  confidence: number;
};

const SINHALA_CHAR = /[඀-෿]/gu;
const LETTER = /\p{L}/gu;

/**
 * Frequent romanized Sinhala words that are not English words. Several common
 * spellings are listed because there is no standard transliteration.
 */
const SINGLISH_WORDS = new Set(
  `mama mata mage magen oya oyage oyata oyala api apita apey ape apige eyala eyage
  kohomada kohoma mokakda mokada mokak monawada mona moko koheda kohe kawda kauda kiyada kiyak kiyakda
  keeyada ganan gana gaana ganak gaanak ganata ganath thiyenawada thiyanawada thiyenawa thiyanawa
  tiyenawa tiyenawada tiyanawa thiyeda tiyeda thiyenne nadda naddha neddha nedda nehe nathi natha
  nemei nemeyi neh puluwanda puluwan puluwand puluwanda puluwanne karanna kranna karanawa karanawada
  karannada denna dennako dennada ganna gannako gannada yawanna yawannada ewanna ewannada ennako
  ennada enawa enawada yanawa yanawada wenawa wenawada wenne ona oney onne onida hari harida harima
  nane naa ane aney machan malli akka ayya nangi honda hondai lassanai wedak gedara gedarata
  kade kadeta salli sallith adu wadi aniwa heta ada dan dhan passe kalin kiyanna kiyala kiyannako
  balanna balannako eka ekak ekata ekka meka mekata oka okata ara arak koi koika welawa dawasa dawas
  labenawa labenawada labenne thiyenneda deliver karanawada order karanna godak tikak tika poddak
  sthuthi stuthi isthuthi ayubowan aayubowan suba subha kamak awulak aulak hodai hodata
  walata welawak kochchara kochcharada karanne kiyanne eke da de wage nam witharai`
    .split(/\s+/)
    .filter(Boolean),
);

/** Romanized Sinhala verb/question endings, e.g. "thiyenawada", "gannako", "karannada". */
const SINGLISH_SUFFIX = /(?:nawada|nnawada|nawa|nnada|nnako|nneda|wada|kda|kada)$/;
const ENGLISH_EXCEPTIONS = new Set(["canada", "panda", "agenda", "veranda", "nawa"]);

export function detectLanguage(text: string): LanguageDetection {
  const letters = text.match(LETTER)?.length ?? 0;
  if (letters === 0) return { language: "unknown", confidence: 0 };
  const sinhala = text.match(SINHALA_CHAR)?.length ?? 0;
  const ratio = sinhala / letters;
  if (ratio >= 0.3) return { language: "si", confidence: Math.min(1, 0.6 + ratio / 2) };

  const words = (text.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => w.length > 1);
  if (words.length === 0) {
    return sinhala > 0
      ? { language: "si", confidence: 0.6 }
      : { language: "unknown", confidence: 0 };
  }
  const hits = words.filter(
    (w) =>
      SINGLISH_WORDS.has(w) ||
      (w.length > 4 && SINGLISH_SUFFIX.test(w) && !ENGLISH_EXCEPTIONS.has(w)),
  ).length;
  const share = hits / words.length;
  if (hits >= 2 || (hits === 1 && words.length <= 3) || share >= 0.25) {
    return { language: "singlish", confidence: Math.min(1, 0.55 + share) };
  }
  if (sinhala > 0) return { language: "si", confidence: 0.5 };
  // Very short messages ("ok", "hi") are weak evidence either way.
  return { language: "en", confidence: words.length >= 3 ? 0.85 : 0.55 };
}

/**
 * The language of a chat: that of the first customer message in which a
 * language can be told with confidence. A greeting such as "hi" does not decide
 * it; the next message does. Null while nothing decides it yet.
 */
export function firstClearLanguage(texts: readonly string[]): Language | null {
  for (const text of texts) {
    const d = detectLanguage(text);
    if (d.language !== "unknown" && d.confidence >= 0.6) return d.language;
  }
  return null;
}

/**
 * Pick the reply language. A chat keeps the language its customer started in
 * (`chat`); until that is known: a confident detection, else the previous
 * one, else the workspace default.
 */
export function chooseReplyLanguage(opts: {
  detected: LanguageDetection;
  previous?: Language | null;
  /** The language of the customer's first clear message in this chat (see firstClearLanguage). */
  chat?: Language | null;
  fallback: Language;
  mode: "match_customer" | "fixed";
  fixed?: Language | null;
}): Language {
  if (opts.mode === "fixed" && opts.fixed) return opts.fixed;
  if (opts.chat) return opts.chat;
  const d = opts.detected;
  if (d.language !== "unknown" && d.confidence >= 0.6) return d.language;
  return opts.previous ?? (d.language !== "unknown" ? d.language : opts.fallback);
}

export const LANGUAGE_NAMES: Record<Language, string> = {
  en: "English",
  si: "Sinhala",
  singlish: "Singlish",
};
