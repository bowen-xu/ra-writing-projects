export interface InverseCandidate {
  readonly input: string;
  readonly line: number;
  readonly column: number | null;
}

export interface InverseCandidates {
  readonly items: readonly InverseCandidate[];
  readonly generatedInput: boolean;
}

function generatedInput(input: string | undefined): boolean {
  return input !== undefined && /\.(?:aux|bbl|bcf|blg|fdb_latexmk|fls|log|out|toc)$/u.test(input);
}

/** Parse SyncTeX edit output with the original signed-column semantics. */
export function parseInverseCandidates(rawOutput: string): InverseCandidates {
  const items: InverseCandidate[] = [];
  let current: {input: string; line?: number; column: number | null} | null = null;
  let generated = false;
  for (const line of rawOutput.split(/\r?\n/u)) {
    const [key, raw] = line.split(/:(.*)/u).map(value => value?.trim());
    if (key === "Input") {
      generated ||= generatedInput(current?.input);
      if (current?.line !== undefined) items.push(current);
      current = {input: raw ?? "", column: null};
    } else if (current !== null && key === "Line") {
      current.line = Number(raw);
    } else if (current !== null && key === "Column") {
      const column = Number(raw);
      // SyncTeX uses -1 for an unknown column. The wire contract is u32|null,
      // so preserve the original parser's None result instead of emitting -1.
      current.column = Number.isSafeInteger(column) && column >= 0 ? column : null;
    }
  }
  generated ||= generatedInput(current?.input);
  if (current?.line !== undefined) items.push(current);
  return {items, generatedInput: generated};
}
