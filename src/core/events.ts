// The yaml-test-suite event notation of a parsed stream.
import * as S from "./syntax.ts";

const styles = [":", "'", '"', "|", ">"];
const escaped: Record<string, string> = {
  "\\": "\\\\",
  "\0": "\\0",
  "\b": "\\b",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
};

function visible(value: string): string {
  return value.replace(/[\\\0\b\n\r\t]/g, (character) => escaped[character] as string);
}

/** One line per event. An unfinished stream has no `-STR`. */
export function eventLines(syntax: S.Syntax): string[] {
  const { text, records, count, tags, error } = syntax;
  // Input that cannot be decoded has no events; input too large has its start.
  if (error?.code === "encoding") return [];
  const lines = ["+STR"];
  for (let index = 0; index < count; index++) {
    const at = index * S.FIELDS;
    const info = records[at + S.INFO] as number;
    const anchor = records[at + S.ANCHOR] as number;
    const tagId = records[at + S.TAG_ID] as number;
    let properties = "";
    if (anchor >= 0) properties += ` &${S.anchorName(text, anchor)}`;
    if (tagId >= 0) properties += ` <${tags[tagId]}>`;
    const flow = S.styleOf(info) !== S.BLOCK;
    switch (S.kindOf(info)) {
      case S.DOCUMENT_START:
        lines.push(info & S.MARKED ? "+DOC ---" : "+DOC");
        break;
      case S.DOCUMENT_END:
        lines.push(info & S.MARKED ? "-DOC ..." : "-DOC");
        break;
      case S.MAPPING_START:
        lines.push(`+MAP${flow ? " {}" : ""}${properties}`);
        break;
      case S.MAPPING_END:
        lines.push("-MAP");
        break;
      case S.SEQUENCE_START:
        lines.push(`+SEQ${flow ? " []" : ""}${properties}`);
        break;
      case S.SEQUENCE_END:
        lines.push("-SEQ");
        break;
      case S.ALIAS:
        lines.push(`=ALI *${S.anchorName(text, records[at + S.START] as number)}`);
        break;
      default:
        lines.push(
          `=VAL${properties} ${styles[S.styleOf(info)]}${visible(S.scalarValue(syntax, index))}`,
        );
    }
  }
  if (!error) lines.push("-STR");
  return lines;
}
