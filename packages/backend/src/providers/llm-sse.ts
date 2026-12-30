// Pure zero-dependency SSE stream parser for OpenAI-compatible /chat/completions responses.
// Handles keep-alive comment lines (e.g. DeepSeek `: keep-alive`), incremental delta content,
// reasoning_content, finish_reason, and final usage metadata.
export function parseSseChatCompletion(rawText: string): Record<string, unknown> {
  const lines = rawText.split(/\r?\n/);
  let id: string | null = null;
  let content = "";
  let reasoningContent = "";
  let finishReason: string | null = null;
  let usage: Record<string, unknown> | null = null;
  let sawDataChunk = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith(":")) continue;
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    if (payload === "[DONE]") break;

    let chunk: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(payload);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      chunk = parsed as Record<string, unknown>;
    } catch {
      continue;
    }

    sawDataChunk = true;
    if (!id && typeof chunk.id === "string" && chunk.id) {
      id = chunk.id;
    }
    if (chunk.usage && typeof chunk.usage === "object" && !Array.isArray(chunk.usage)) {
      usage = chunk.usage as Record<string, unknown>;
    }
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    const first = choices[0] && typeof choices[0] === "object" ? choices[0] as Record<string, unknown> : null;
    if (!first) continue;

    if (typeof first.finish_reason === "string" && first.finish_reason) {
      finishReason = first.finish_reason;
    }
    const delta = first.delta && typeof first.delta === "object" ? first.delta as Record<string, unknown> : null;
    if (delta) {
      if (typeof delta.content === "string") content += delta.content;
      if (typeof delta.reasoning_content === "string") reasoningContent += delta.reasoning_content;
    } else if (first.message && typeof first.message === "object") {
      const msg = first.message as Record<string, unknown>;
      if (typeof msg.content === "string") content += msg.content;
      if (typeof msg.reasoning_content === "string") reasoningContent += msg.reasoning_content;
    }
  }

  if (!sawDataChunk) {
    return { unparsable: rawText.slice(0, 20000) };
  }

  const message: Record<string, unknown> = { content };
  if (reasoningContent) message.reasoning_content = reasoningContent;
  const choice: Record<string, unknown> = { message };
  if (finishReason) choice.finish_reason = finishReason;

  return {
    ...(id ? { id } : {}),
    choices: [choice],
    ...(usage ? { usage } : {}),
  };
}
