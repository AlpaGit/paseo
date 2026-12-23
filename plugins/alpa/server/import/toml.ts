export type TomlValue = string | boolean | TomlValue[] | TomlTable;
export type TomlTable = Map<string, TomlValue>;

const BARE_KEY = /[\w-]+/uy;
/** Numbers and dates: kept as written, since nothing here reads one. */
const BARE_VALUE = /[\w.:+-]+/uy;
const SPACE = /[ \t]*/uy;
const SPACE_AND_LINES = /(?:[ \t\r\n]|#[^\n]*)*/uy;
const END_OF_LINE = /[ \t]*(?:#[^\n]*)?(?:\r?\n|$)/uy;
const ESCAPES: Readonly<Record<string, string>> = {
  b: "\b",
  t: "\t",
  n: "\n",
  f: "\f",
  r: "\r",
  '"': '"',
  "\\": "\\",
};

/**
 * Reads the TOML of a project's `.a1pa/worktree.toml`: tables, strings, booleans and lists. The
 * plugin can import no reader, and this one refuses a whole file rather than guess at a part of it.
 */
export function parseToml(text: string): TomlTable {
  return new Reader(text).file();
}

class Reader {
  private at = 0;

  constructor(private readonly text: string) {}

  file(): TomlTable {
    const root: TomlTable = new Map();
    const opened = new Set<TomlTable>();
    let table = root;
    for (;;) {
      this.skip(SPACE_AND_LINES);
      if (this.at >= this.text.length) return root;
      if (this.take("[")) {
        if (this.take("[")) this.fail("lists of tables are not read");
        table = this.tableAt(root, this.keys());
        this.expect("]");
        if (opened.has(table)) this.fail("a table is there twice");
        opened.add(table);
      } else this.pair(table);
      if (this.match(END_OF_LINE) === null) this.fail("something follows on the line");
    }
  }

  private pair(table: TomlTable): void {
    const keys = this.keys();
    const last = keys.pop()!;
    this.expect("=");
    this.skip(SPACE);
    const target = this.tableAt(table, keys);
    if (target.has(last)) this.fail(`${last} is there twice`);
    target.set(last, this.value());
  }

  private tableAt(from: TomlTable, keys: readonly string[]): TomlTable {
    let table = from;
    for (const key of keys) {
      const next = table.get(key) ?? new Map<string, TomlValue>();
      if (!(next instanceof Map)) this.fail(`${key} is not a table`);
      table.set(key, next);
      table = next;
    }
    return table;
  }

  private keys(): string[] {
    const keys: string[] = [];
    do {
      this.skip(SPACE);
      keys.push(this.quoted() ?? this.match(BARE_KEY) ?? this.fail("a name is missing"));
      this.skip(SPACE);
    } while (this.take("."));
    return keys;
  }

  private value(): TomlValue {
    const words = this.quoted();
    if (words !== null) return words;
    if (this.take("[")) return this.list();
    if (this.take("{")) return this.inlineTable();
    const bare = this.match(BARE_VALUE) ?? this.fail("a value is missing");
    return bare === "true" || (bare === "false" ? false : bare);
  }

  private list(): TomlValue[] {
    const values: TomlValue[] = [];
    for (;;) {
      this.skip(SPACE_AND_LINES);
      if (this.take("]")) return values;
      values.push(this.value());
      this.skip(SPACE_AND_LINES);
      if (!this.take(",")) {
        this.expect("]");
        return values;
      }
    }
  }

  private inlineTable(): TomlTable {
    const table: TomlTable = new Map();
    this.skip(SPACE);
    if (this.take("}")) return table;
    do this.pair(table);
    while ((this.skip(SPACE), this.take(",")));
    this.expect("}");
    return table;
  }

  private quoted(): string | null {
    for (const quote of ['"""', "'''", '"', "'"]) {
      if (!this.take(quote)) continue;
      const start = this.at;
      const isLong = quote.length === 3;
      const hasEscapes = quote.startsWith('"');
      for (; !this.text.startsWith(quote, this.at); this.at += 1) {
        const char = this.text[this.at];
        if (char === undefined || (char === "\n" && !isLong)) this.fail("a text does not end");
        if (char === "\\" && hasEscapes) this.at += 1;
      }
      let words = this.text.slice(start, this.at);
      this.at += quote.length;
      if (isLong) {
        // A text can end with one or two quotes of its own.
        while (this.take(quote[0]!)) words += quote[0];
        words = words.replace(/^\r?\n/u, "");
      }
      return hasEscapes ? this.unescape(words) : words;
    }
    return null;
  }

  private unescape(words: string): string {
    return words.replace(
      /\\(?:u([\da-f]{4})|U([\da-f]{8})|[ \t]*\r?\n\s*|([\s\S]))/giu,
      (_, short?: string, long?: string, char?: string) => {
        const code = short ?? long;
        if (code) return String.fromCodePoint(Number.parseInt(code, 16));
        // A line that goes on.
        if (char === undefined) return "";
        return ESCAPES[char] ?? this.fail(`\\${char} is no escape`);
      },
    );
  }

  private take(word: string): boolean {
    if (!this.text.startsWith(word, this.at)) return false;
    this.at += word.length;
    return true;
  }

  private expect(word: string): void {
    if (!this.take(word)) this.fail(`${word} is missing`);
  }

  private skip(pattern: RegExp): void {
    this.match(pattern);
  }

  private match(pattern: RegExp): string | null {
    pattern.lastIndex = this.at;
    const found = pattern.exec(this.text);
    if (!found) return null;
    this.at = pattern.lastIndex;
    return found[0];
  }

  private fail(why: string): never {
    const line = this.text.slice(0, this.at).split("\n").length;
    throw new Error(`${why} (line ${line})`);
  }
}
