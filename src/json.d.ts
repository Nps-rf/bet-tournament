// Node.js 24 supports raw decimal JSON literals. TypeScript 5.9 lacks this declaration.
interface JSON {
  rawJSON(text: string): unknown;
}
