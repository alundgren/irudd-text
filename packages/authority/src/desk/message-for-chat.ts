import type { MarkForAgent, QuestionForAgent } from "./desk-schemas.ts";

function describeMark(mark: MarkForAgent): string {
  const file = mark.filePath ?? mark.uri;
  const place = mark.startLine === undefined ? file : `${file}, line ${mark.startLine}`;
  return `${mark.number}. ${mark.words ? `${place}: ${mark.words}` : place}`;
}

export function messageForChat({ questionId, message, marks }: QuestionForAgent): string {
  return [
    marks.length > 0 ? "Marks from irudd-text" : "Message from irudd-text",
    ...(message ? [message] : []),
    ...(marks.length > 0 ? [marks.map(describeMark).join("\n")] : []),
    `Call marks_read with questionId ${questionId}, then reply with marks_answer so the answer shows in irudd-text.`,
  ].join("\n\n");
}
