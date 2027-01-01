import type { Client } from "pg";
import type { Embedder } from "./embeddings.ts";

/** One rule, and the line it starts on, counting from 1 the way an editor does. */
export interface Rule {
  line: number;
  content: string;
}

export interface PolicyDocument {
  /** The short name in a citation, such as "credit-terms". */
  documentId: string;
  title: string;
  rules: Rule[];
}

/**
 * Splits a document into one passage per rule. A new rule starts at "1.", "2)" or "-", or after an empty line.
 * A line that only continues the rule above is added to it. Headings and empty lines are not rules.
 */
export function splitIntoRules(text: string): Rule[] {
  const rules: Rule[] = [];
  let open = false; // is the line above part of a rule?
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) {
      open = false;
      continue;
    }
    const marker = /^(\d+[.)]|[-*])\s+/;
    if (open && !marker.test(line)) rules[rules.length - 1].content += ` ${line}`;
    else rules.push({ line: i + 1, content: line.replace(marker, "") });
    open = true;
  }
  return rules;
}

/** pgvector reads an embedding as text, like [0.12,-0.03,...]. */
export const toVector = (embedding: number[]): string => JSON.stringify(embedding);

/**
 * Saves a document and all of its rules in place of the old version. Call it inside a transaction with the company
 * set, so either the whole new version is saved or the old one stays. Make the embeddings before that transaction
 * starts, because a slow model must not keep a database connection waiting. Returns how many old rules it removed.
 */
export async function replaceDocument(db: Client, orgId: string, { documentId, title, rules }: PolicyDocument, embeddings: number[][], model: string): Promise<number> {
  await db.query(
    `INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)
     ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title, updated_at = now()`,
    [orgId, documentId, title],
  );
  const { rowCount } = await db.query("DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, documentId]);
  // unnest turns the three lists into rows, so all rules are saved with one trip to the database.
  await db.query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, $2, r.line, r.content, r.embedding::vector, $3
     FROM unnest($4::int[], $5::text[], $6::text[]) AS r (line, content, embedding)`,
    [orgId, documentId, model, rules.map((rule) => rule.line), rules.map((rule) => rule.content), embeddings.map(toVector)],
  );
  return rowCount ?? 0;
}

/** What a rule's embedding is made from. The title says what a short rule such as "Not above 15%" is about. */
export const embedRules = (embedder: Embedder, { title, rules }: PolicyDocument): Promise<number[][]> => embedder.embed(rules.map((rule) => `${title}: ${rule.content}`));
