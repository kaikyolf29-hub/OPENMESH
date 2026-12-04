/**
 * Helpers for content parts that a provider cannot take as they are (documents, mostly), shared
 * by the adapters and the server.
 */
import type { ContentPart } from "../../contracts/index.js";

export type DocumentPart = Extract<ContentPart, { type: "document" }>;

/**
 * What the model sees in place of content it cannot read (a PDF sent to a text-only model, block
 * types added to an API later). Failing the request instead would break an agent session for
 * good: Claude Code keeps a PDF it read in every later request.
 */
export function omittedContentNote(contentType: string): string {
  return `[Content of type "${contentType}" was left out: the model answering this request cannot read it.]`;
}

/** Media types whose bytes are plain text, so any model can read them once decoded. */
const TEXT_MEDIA = /^(?:text\/[\w.+-]+|application\/(?:json|xml|x-yaml|yaml|csv|[\w.+-]+\+(?:json|xml)))$/i;

export function isTextMediaType(mediaType: string): boolean {
  return TEXT_MEDIA.test(mediaType.split(";")[0]?.trim() ?? "");
}

/** The text of a text-type document, or undefined for binary types such as PDF. */
export function documentText(part: DocumentPart): string | undefined {
  if (!isTextMediaType(part.mediaType)) return undefined;
  return Buffer.from(part.data, "base64").toString("utf8");
}

/** Text that stands in for a document: its own text for text types, a note for the rest. */
export function documentFallbackText(part: DocumentPart): string {
  return documentText(part) ?? omittedContentNote(`document ${part.mediaType}`);
}

export const PDF_MEDIA_TYPE = "application/pdf";

export function isPdf(part: DocumentPart): boolean {
  return part.mediaType.toLowerCase() === PDF_MEDIA_TYPE;
}
