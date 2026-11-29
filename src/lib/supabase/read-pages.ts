type ReadError = { message: string };
const PAGE_SIZE = 200;

export function requireRead<T>(source: string, result: { data: T; error: ReadError | null }): T {
  if (result.error) throw new Error(`Could not read ${source}`, { cause: result.error });
  return result.data;
}

/** Read all pages of a query ordered by a unique, immutable key. */
export async function readPages<T>(
  source: string,
  read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: ReadError | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const page = requireRead(source, await read(from, from + PAGE_SIZE - 1)) ?? [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}
