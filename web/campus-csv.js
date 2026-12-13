export function parseCampusCsv(source, defaults) {
  const rows = [];
  let row = [], field = "", state = "field";
  const text = source.replace(/^\uFEFF/, "");
  const finishField = () => { row.push(field); field = ""; state = "field"; };
  const finishRow = () => {
    finishField();
    if (row.some(value => value.trim())) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (state === "quoted") {
      if (char === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') state = "closed";
      else field += char;
    } else if (char === ",") finishField();
    else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      finishRow();
    } else if (char === '"' && !field && state === "field") state = "quoted";
    else if (state === "closed" || char === '"') throw new Error("Invalid quotation in CSV.");
    else field += char;
  }
  if (state === "quoted") throw new Error("The CSV has an unclosed quoted cell.");
  finishRow();
  if (rows.length < 2 || rows.length > 21) throw new Error("Include a header and 1–20 lesson rows.");
  const headers = rows.shift().map(value => value.trim().toLowerCase());
  const inputIndex = headers.findIndex(name => ["input", "knowledge_point", "lesson_plan", "textbook_paragraph"].includes(name));
  if (inputIndex < 0) throw new Error("A CSV header must include input, knowledge_point, lesson_plan, or textbook_paragraph.");
  const fallbackKind = { knowledge_point: "knowledge", lesson_plan: "lesson", textbook_paragraph: "textbook" }[headers[inputIndex]] ?? defaults.kind;
  return rows.map((cells, index) => {
    const input = cells[inputIndex]?.trim();
    const kind = cells[headers.indexOf("kind")]?.trim() || fallbackKind;
    const language = cells[headers.indexOf("language")]?.trim() || defaults.language;
    if (!input || input.length > 1200 || !["knowledge", "lesson", "textbook"].includes(kind) ||
        !["zh-Hant", "zh-Hans"].includes(language) || cells.length !== headers.length) {
      throw new Error(`Invalid input, kind, language, or column count on CSV data row ${index + 1}.`);
    }
    return { ...defaults, input, kind, language };
  });
}
