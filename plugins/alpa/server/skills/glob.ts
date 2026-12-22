/** Matches a path with `/` between its parts, from the folder the pattern belongs to. */
export type Matcher = (path: string) => boolean;

/**
 * `*` within a part, `**` across parts, `?` one character, `{a,b}` either. A pattern without a `/`
 * matches a name at any depth; one that starts with `/` only matches from its folder.
 */
export function glob(pattern: string): Matcher {
  const anchored = pattern.includes("/");
  const source = toSource(pattern.replace(/^\//, ""));
  // A brace left open makes no expression: that pattern matches nothing.
  if (source === null) return () => false;
  const expression = new RegExp(`${anchored ? "^" : "(?:^|/)"}${source}$`, "i");
  return (path) => expression.test(path);
}

function toSource(pattern: string): string | null {
  let depth = 0;
  const source = pattern.replace(/\*\*\/|\*\*|[*?{},]|[.+^$()|[\]\\]/g, (token) => {
    switch (token) {
      case "**/":
        return "(?:.*/)?";
      case "**":
        return ".*";
      case "*":
        return "[^/]*";
      case "?":
        return "[^/]";
      case "{":
        depth += 1;
        return "(?:";
      case "}":
        if (depth === 0) return "\\}";
        depth -= 1;
        return ")";
      case ",":
        return depth > 0 ? "|" : ",";
      default:
        return `\\${token}`;
    }
  });
  return depth === 0 ? source : null;
}
