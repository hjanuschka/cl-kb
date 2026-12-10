// Minimal protobuf-text reader for agents/knowledge_base/**/COMMON_METADATA.
// Handles only what the KB uses: an outer `agentic_review { ... }` message,
// nested `capability_groups { ... }`, and scalar string fields (`rules`,
// `path_expression`, `content_patterns`) that may repeat. Unknown fields
// are preserved as raw strings so a KB change does not crash the loader.

export interface CapabilityGroup {
  pathExpression?: string;
  contentPatterns: string[];
  rules: string[];
}

export interface Metadata {
  groups: CapabilityGroup[];
}

type Node = { kind: "msg"; fields: Field[] } | { kind: "str"; value: string };
interface Field {
  name: string;
  value: Node;
}

function tokenize(src: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "#") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
      continue;
    }
    if (c === "{" || c === "}" || c === ":") {
      tokens.push(c);
      i++;
      continue;
    }
    if (c === '"') {
      let s = "";
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\" && i + 1 < src.length) {
          const n = src[i + 1];
          const esc: Record<string, string> = {
            n: "\n", t: "\t", r: "\r", "\\": "\\", '"': '"',
          };
          s += esc[n] ?? n;
          i += 2;
          continue;
        }
        s += src[i++];
      }
      i++;
      tokens.push(JSON.stringify(s));
      continue;
    }
    let ident = "";
    while (
      i < src.length &&
      !/[\s{}:#"]/.test(src[i])
    ) {
      ident += src[i++];
    }
    tokens.push(ident);
  }
  return tokens;
}

function parseMessage(tokens: string[], i: number, closer: "}" | "EOF"): [Field[], number] {
  const fields: Field[] = [];
  while (i < tokens.length) {
    const tok = tokens[i];
    if (closer === "}" && tok === "}") return [fields, i + 1];
    const name = tok;
    i++;
    if (tokens[i] === ":") {
      i++;
      const v = tokens[i++];
      if (v.startsWith('"')) {
        fields.push({ name, value: { kind: "str", value: JSON.parse(v) } });
      } else {
        fields.push({ name, value: { kind: "str", value: v } });
      }
    } else if (tokens[i] === "{") {
      i++;
      const [inner, next] = parseMessage(tokens, i, "}");
      fields.push({ name, value: { kind: "msg", fields: inner } });
      i = next;
    } else {
      throw new Error(`expected ':' or '{' after '${name}'`);
    }
  }
  if (closer === "}") throw new Error("unterminated '{'");
  return [fields, i];
}

function stringField(fields: Field[], name: string): string | undefined {
  for (const f of fields) {
    if (f.name === name && f.value.kind === "str") return f.value.value;
  }
  return undefined;
}

function repeatedString(fields: Field[], name: string): string[] {
  const out: string[] = [];
  for (const f of fields) {
    if (f.name === name && f.value.kind === "str") out.push(f.value.value);
  }
  return out;
}

export function parseMetadata(src: string): Metadata {
  const tokens = tokenize(src);
  const [top] = parseMessage(tokens, 0, "EOF");
  const groups: CapabilityGroup[] = [];
  for (const f of top) {
    if (f.name !== "agentic_review" || f.value.kind !== "msg") continue;
    for (const g of f.value.fields) {
      if (g.name !== "capability_groups" || g.value.kind !== "msg") continue;
      groups.push({
        pathExpression: stringField(g.value.fields, "path_expression"),
        contentPatterns: repeatedString(g.value.fields, "content_patterns"),
        rules: repeatedString(g.value.fields, "rules"),
      });
    }
  }
  return { groups };
}
