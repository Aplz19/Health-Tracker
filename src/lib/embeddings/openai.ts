/** Server-only OpenAI embedding utilities for semantic food search. */

export const FOOD_EMBEDDING_MODEL = "text-embedding-3-small";

const FOOD_EMBEDDING_DIMENSIONS = 1536;

function parseEmbeddings(payload: unknown, count: number): number[][] {
  const data = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(data) || data.length !== count) {
    throw new Error("Embedding response was incomplete");
  }

  const embeddings: number[][] = [];
  const indices = new Set<number>();
  for (const item of data) {
    const index: unknown = item?.index;
    const embedding: unknown = item?.embedding;
    if (typeof index !== "number" || !Number.isInteger(index) ||
        index < 0 || index >= count || indices.has(index)) {
      throw new Error("Embedding response contained an invalid index");
    }
    if (!Array.isArray(embedding) || embedding.length !== FOOD_EMBEDDING_DIMENSIONS ||
        !embedding.every((value) => typeof value === "number" && Number.isFinite(value))) {
      throw new Error("Embedding response contained an invalid vector");
    }
    indices.add(index);
    embeddings[index] = embedding;
  }
  return embeddings;
}

export async function generateEmbeddings(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];

  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    throw new Error('OPENAI_API_KEY environment variable is not set');
  }

  const response = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: FOOD_EMBEDDING_MODEL,
      input: texts,
      encoding_format: "float",
    }),
  });

  if (!response.ok) {
    throw new Error(`Embedding request failed with HTTP ${response.status}`);
  }

  return parseEmbeddings(await response.json(), texts.length);
}

export async function generateEmbedding(text: string): Promise<number[]> {
  const [embedding] = await generateEmbeddings([text]);
  return embedding;
}
