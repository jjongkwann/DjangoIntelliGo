export type Token = {
  value: string;
  start: number; // inclusive
  end: number; // exclusive
};

export type ManagePyParse = {
  isManagePy: boolean;
  manageIndex: number; // index of manage.py token in tokens, -1 if not found
  tokens: Token[];
  // If cursor is in position to complete the command right after manage.py
  canCompleteCommand: boolean;
  commandPrefix: string | null;
  // Command detected immediately after manage.py (if any)
  commandName: string | null;
  // Option completion context and prefix after a command
  canCompleteOption: boolean;
  optionPrefix: string | null;
  // Collected option tokens already present after the command (values start with '-')
  usedOptions: string[];
};

/**
 * Split a line into tokens while tracking start/end indices.
 * Handles simple quotes (' and ") but does not support escapes inside quotes.
 */
export function tokenizeWithRanges(line: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    // skip whitespace
    while (i < n && /\s/.test(line[i]!)) i++;
    if (i >= n) break;
    const start = i;
    let value = '';
    let quote: '"' | "'" | null = null;
    while (i < n) {
      const ch = line[i]!;
      if (quote) {
        if (ch === quote) {
          i++;
          break;
        }
        value += ch;
        i++;
      } else {
        if (ch === '"' || ch === "'") {
          quote = ch as '"' | "'";
          i++;
        } else if (/\s/.test(ch)) {
          break;
        } else {
          value += ch;
          i++;
        }
      }
    }
    const end = i;
    tokens.push({ value, start, end });
    // skip trailing whitespace for this token
    while (i < n && /\s/.test(line[i]!)) i++;
  }
  return tokens;
}

/** Detect if the input line looks like a manage.py invocation and compute command prefix. */
export function parseManagePy(line: string, cursor: number): ManagePyParse {
  const tokens = tokenizeWithRanges(line);
  const manageIndex = tokens.findIndex(t => /(^|\/)manage\.py$/.test(t.value));
  const res: ManagePyParse = {
    isManagePy: manageIndex >= 0,
    manageIndex,
    tokens,
    canCompleteCommand: false,
    commandPrefix: null,
    commandName: null,
    canCompleteOption: false,
    optionPrefix: null,
    usedOptions: [],
  };
  if (manageIndex < 0) return res;

  // If there is a token immediately after manage.py, use it as prefix when cursor is on or after it
  const after = tokens[manageIndex + 1];
  if (after) {
    res.commandName = after.value || null;
  }
  if (!after) {
    // If cursor is positioned after manage.py (even with spaces), allow completion with empty prefix
    const manageTok = tokens[manageIndex]!;
    if (cursor >= manageTok.end) {
      res.canCompleteCommand = true;
      res.commandPrefix = '';
    }
    return res;
  }

  // If cursor is within the next token (or exactly at its end), treat as prefix
  if (cursor >= after.start && cursor <= after.end) {
    const prefixLen = Math.max(0, cursor - after.start);
    res.canCompleteCommand = true;
    res.commandPrefix = after.value.slice(0, prefixLen);
    return res;
  }

  // From here on, we are after the command token: consider option completion context
  const rest = tokens.slice(manageIndex + 2);
  const used: string[] = [];
  for (const t of rest) {
    if (t.value.startsWith('-')) used.push(t.value);
  }
  res.usedOptions = used;

  // Find token under cursor among the rest
  const under = rest.find(t => cursor >= t.start && cursor <= t.end);
  if (under) {
    if (under.value.startsWith('-')) {
      const prefixLen = Math.max(0, cursor - under.start);
      res.canCompleteOption = true;
      res.optionPrefix = under.value.slice(0, prefixLen);
      return res;
    }
  }

  // If cursor is after the last token (or there is no further token) and after a space, allow option completion with empty prefix
  const last = rest.length > 0 ? rest[rest.length - 1] : after;
  if (cursor >= last.end) {
    res.canCompleteOption = true;
    res.optionPrefix = '';
    return res;
  }

  return res;
}
