export interface DecodedError {
  /** Custom program error number, when the failure was a program error. */
  code?: number;
  /** Error name from the program IDL or Anchor log line (e.g. `InvalidKeeper`). */
  name?: string;
  message: string;
  /** Index of the failing instruction, counting the compute-budget instruction MarketForge prepends. */
  instruction?: number;
}

interface IdlError {
  code: number;
  name: string;
  msg?: string;
}

/** Maps custom program error numbers to names using registered IDLs and Anchor's log lines. */
export class ErrorRegistry {
  private byCode = new Map<number, IdlError>();

  register(errors: IdlError[] = []) {
    for (const e of errors) this.byCode.set(e.code, e);
  }

  decode(err: unknown, logs: string[]): DecodedError {
    const raw = describe(err);
    const anchor = logs
      .map((l) => /Error Code: (\w+)\. Error Number: (\d+)\. Error Message: (.*?)\.?$/.exec(l))
      .find(Boolean);
    if (anchor) {
      return { code: Number(anchor[2]), name: anchor[1], message: anchor[3], instruction: raw.instruction };
    }
    if (raw.code !== undefined) {
      const known = this.byCode.get(raw.code);
      return { code: raw.code, name: known?.name, message: known?.msg ?? `custom program error ${raw.code}`, instruction: raw.instruction };
    }
    return { message: raw.message, instruction: raw.instruction };
  }
}

function describe(err: unknown): { code?: number; instruction?: number; message: string } {
  const text = String((err as { toString?: () => string })?.toString?.() ?? err);
  // LiteSVM's InstructionError exposes index() and err(); fall back to parsing its string form.
  const e = err as { index?: number | (() => number); err?: () => unknown };
  let instruction: number | undefined;
  if (typeof e?.index === 'function') instruction = e.index();
  else if (typeof e?.index === 'number') instruction = e.index;
  let code: number | undefined;
  const inner = typeof e?.err === 'function' ? e.err() : undefined;
  const innerCode = (inner as { code?: number })?.code;
  if (typeof innerCode === 'number') code = innerCode;
  const m = /Custom\((\d+)\)/.exec(text);
  if (code === undefined && m) code = Number(m[1]);
  return { code, instruction, message: text };
}
