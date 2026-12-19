import { shellQuote } from "./shell";

export type SendMessage = {
  type: "rex-web:send";
  id: unknown;
  text: string;
  files: File[];
  enter: boolean;
};

export function parseSend(data: unknown): SendMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const message = data as Record<string, unknown>;
  if (message.type !== "rex-web:send" || typeof message.text !== "string")
    return null;
  const files = Array.isArray(message.files) ? message.files : [];
  if (!files.every((file) => file instanceof File)) return null;
  return {
    type: "rex-web:send",
    id: message.id,
    text: message.text,
    files,
    enter: message.enter === true,
  };
}

export const fillPaths = (text: string, paths: string[]) =>
  text.replaceAll("{{paths}}", paths.map(shellQuote).join(" "));
