export function withUnixLineEndings(raw: string): string {
  return raw.replace(/\r\n?/g, "\n");
}

export function quote(text: string | undefined): string {
  return text === undefined ? "nothing" : JSON.stringify(text);
}
