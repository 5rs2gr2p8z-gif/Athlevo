/*
 * The one place the assessment calls an AI model. It reuses the OpenAI key and model the app already uses
 * for the coach, daily brief and plan generation, so there is no new vendor, key or recurring cost.
 * Pure input → JSON output; the caller validates everything before it reaches a coach.
 */
import { meteredOpenAI } from "./aiUsage.js";
import { buildAiMessages, AI_PROMPT_VERSION } from "./assessmentReport.js";

export const ASSESSMENT_MODEL = "gpt-5.5";

function extractText(data) {
  if (data && typeof data.output_text === "string" && data.output_text.trim()) return data.output_text.trim();
  const output = Array.isArray(data && data.output) ? data.output : [];
  for (const item of output) {
    const content = Array.isArray(item && item.content) ? item.content : [];
    for (const part of content) {
      if (part && part.type === "output_text" && typeof part.text === "string") return part.text;
    }
  }
  return null;
}

export async function requestAssessmentDraft(evidence, { apiKey, fetchImpl, userId = null, timeoutMs = 90000 } = {}) {
  if (!apiKey) throw new Error("ai_not_configured");
  const { system, user } = buildAiMessages(evidence);
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await meteredOpenAI({ feature: "assessment", userId, fetchImpl }, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: ASSESSMENT_MODEL,
        reasoning: { effort: "medium" },
        text: { format: { type: "json_object" } },
        input: [
          { role: "developer", content: system },
          { role: "user", content: user }
        ]
      }),
      signal: controller ? controller.signal : undefined
    });
    if (!response.ok) throw new Error(`ai_http_${response.status}`);
    const data = await response.json();
    const raw = extractText(data);
    if (!raw) throw new Error("ai_empty");
    let parsed;
    try { parsed = JSON.parse(raw); } catch { throw new Error("ai_not_json"); }
    return { raw: parsed, model: ASSESSMENT_MODEL, prompt_version: AI_PROMPT_VERSION, usage: data && data.usage ? data.usage : null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
