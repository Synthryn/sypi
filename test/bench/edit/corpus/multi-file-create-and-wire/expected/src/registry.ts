import { csvFormat } from "./csv.ts";
import { jsonFormat } from "./json.ts";
import { textFormat } from "./text.ts";

export const formats = {
  json: jsonFormat,
  text: textFormat,
  csv: csvFormat,
};
