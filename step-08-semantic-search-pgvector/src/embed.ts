import { env } from "cloudflare:workers";
import { realEmbedder, REAL_MODEL, testEmbedder, type Embedder } from "./embeddings.ts";

/** Asks bge-m3 through Cloudflare's AI connection, env.AI. It needs no API key: Cloudflare knows which Worker is asking. */
const workersAi = realEmbedder(async (texts) => {
  const answer = await env.AI.run(REAL_MODEL, { text: texts });
  // The model has several kinds of answer. Ours is the one with "data"; anything else fails the check that follows.
  return "data" in answer ? answer.data : undefined;
});

/** The embedder that `name` stands for. It never guesses: an unknown name is a mistake in cloudflare.config.ts. */
export function chooseEmbedder(name: string): Embedder {
  if (name === "workers-ai") return workersAi;
  if (name === "test") return testEmbedder;
  throw new Error(`There is no embedder named "${name}"`);
}

/** The embedder this server uses, for passages and for questions alike. */
export const embedder = (): Embedder => chooseEmbedder(env.EMBEDDER);
