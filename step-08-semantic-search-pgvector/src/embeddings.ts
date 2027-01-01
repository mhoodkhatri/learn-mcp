// Turns texts into embeddings: lists of 1,024 numbers, where texts with similar meaning get similar lists.
// Both the server and our scripts use this file, so it imports nothing that only exists inside a Worker.

export const DIMENSIONS = 1024;
export const REAL_MODEL = "@cf/baai/bge-m3";
export const TEST_MODEL = "test-lexicon";

/** Something that makes embeddings. `model` is saved beside each one, because two models' lists can't be compared. */
export interface Embedder {
  readonly model: string;
  /** One embedding for each text, in the same order. */
  embed(texts: string[]): Promise<number[][]>;
}

/** Fails loudly unless there is one list per text, and each has exactly 1,024 real numbers. */
export function checkEmbeddings(answer: unknown, howMany: number): number[][] {
  if (!Array.isArray(answer) || answer.length !== howMany) throw new Error(`Expected ${howMany} embeddings from the model, but got ${Array.isArray(answer) ? answer.length : "none"}`);
  for (const list of answer) {
    if (!Array.isArray(list) || list.length !== DIMENSIONS || !list.every(Number.isFinite)) {
      throw new Error(`Expected ${DIMENSIONS} numbers in each embedding, but one has ${Array.isArray(list) ? list.length : "none"}, or holds something that isn't a number`);
    }
  }
  return answer;
}

// How many texts we send in one request. A long document is sent in several.
const BATCH = 50;

/** The real model. `ask` sends one batch to it: through Cloudflare's AI connection in the server, over the internet in a script. */
export const realEmbedder = (ask: (texts: string[]) => Promise<unknown>): Embedder => ({
  model: REAL_MODEL,
  async embed(texts) {
    const embeddings: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = texts.slice(i, i + BATCH);
      embeddings.push(...checkEmbeddings(await ask(batch), batch.length));
    }
    return embeddings;
  },
});

// ---------- The test embedder ----------

// Words that the test embedder treats as one word. It is a fixed list, not real understanding.
const SAME_MEANING = [
  ["discount", "off", "cheaper", "reduction"],
  ["return", "returned", "refund", "back"],
  ["customer", "buyer", "shop", "client"],
  ["new", "first"],
  ["pay", "paid", "payment", "bill"],
  ["day", "week", "long"],
  ["damaged", "broken", "spoiled"],
  ["approval", "permission", "approve"],
  ["delivery", "delivered", "transport", "shipping"],
  ["clothes", "laundry", "washing", "bedsheet"],
];
const MEANING = new Map(SAME_MEANING.flatMap((group) => group.map((word) => [word, group[0]] as const)));
// Very common words say nothing about the subject.
const IGNORED = new Set("a an the i we you they it is are be may can do does what which who how for of to in on at and or if with without from their them our us my not no any this that s t".split(" "));

/** Turns a word into a place from 0 to 1,023, always the same place for the same word. */
function placeOf(word: string): number {
  let hash = 0;
  for (const letter of word) hash = (hash * 31 + letter.charCodeAt(0)) % 1_000_003;
  return hash % DIMENSIONS;
}

/**
 * For tests and CI. It counts words, so it needs no internet and always gives the same answer. It shows that the
 * search is wired correctly. It can't show how good the real search is.
 */
export const testEmbedder: Embedder = {
  model: TEST_MODEL,
  async embed(texts) {
    return texts.map((text) => {
      const embedding = Array<number>(DIMENSIONS).fill(0);
      for (const word of text.toLowerCase().match(/[a-z]+|\d[\d,.]*/g) ?? []) {
        if (IGNORED.has(word)) continue;
        // Every amount counts as the same word, much like a real model, which can hardly tell 10% from 40%.
        const single = /^\d/.test(word) ? "number" : word.length > 3 ? word.replace(/s$/, "") : word;
        embedding[placeOf(MEANING.get(single) ?? single)] += 1;
      }
      // A list of only zeros has no direction, so its distance to anything can't be measured.
      if (!embedding.some((number) => number > 0)) embedding[0] = 1;
      return embedding;
    });
  },
};
