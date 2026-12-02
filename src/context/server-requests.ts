import type { ClarifyQuestion, PromptReq, PromptPart } from "../types/message"

export type ServerRequest = { id: string; method: string; params: Record<string, unknown> }

function strings(raw: unknown): string[] | undefined {
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : undefined
}

export function clarifyQuestions(raw: unknown): ClarifyQuestion[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return []
  const p = raw as Record<string, unknown>
  if (Array.isArray(p.questions)) {
    const seen = new Set<string>()
    const list = p.questions.flatMap((entry, index) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return []
      const q = entry as Record<string, unknown>
      if (typeof q.question !== "string" || !q.question.trim()) return []
      const preferred = typeof q.qid === "string" && q.qid.trim() ? q.qid : `q${index}`
      const qid = seen.has(preferred) ? `q${index}-${seen.size}` : preferred
      seen.add(qid)
      return [{ qid, question: q.question, choices: strings(q.choices) ?? null, multi_select: q.multi_select === true }]
    })
    if (list.length) return list
  }
  if (typeof p.question !== "string" || !p.question.trim()) return []
  const qid = typeof p.qid === "string" && p.qid.trim() ? p.qid : "q0"
  return [{ qid, question: p.question, choices: strings(p.choices) ?? null, multi_select: p.multi_select === true }]
}

export function clarifyAnswers(raw: unknown): Record<string, string | null> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  return Object.fromEntries(Object.entries(raw).filter((v): v is [string, string | null] => v[1] === null || typeof v[1] === "string"))
}

export function prompt(raw: unknown): PromptReq | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const frame = raw as Record<string, unknown>
  if (typeof frame.id !== "string" || typeof frame.method !== "string" || !frame.params || typeof frame.params !== "object" || Array.isArray(frame.params)) return null
  const p = frame.params as Record<string, unknown>
  if (typeof p.session_id !== "string") return null
  const base = { id: frame.id, session_id: p.session_id }
  if (frame.method === "approval" && typeof p.request_id === "string") return {
    ...base, variant: "approval", request_id: p.request_id,
    command: typeof p.command === "string" ? p.command : "",
    description: typeof p.description === "string" ? p.description : "",
    choices: strings(p.choices), pattern_keys: strings(p.pattern_keys),
    allow_permanent: p.allow_permanent !== false, allow_session: p.allow_session !== false,
  }
  if (frame.method === "sudo") return { ...base, variant: "sudo", command: typeof p.command === "string" ? p.command : "" }
  if (frame.method === "secret" && typeof p.env_var === "string" && typeof p.prompt === "string")
    return { ...base, variant: "secret", env_var: p.env_var, prompt: p.prompt }
  if (frame.method !== "clarify") return null
  const questions = clarifyQuestions(p)
  if (!questions.length) return null
  const answers = clarifyAnswers(p.answers)
  return { ...base, variant: "clarify", questions, answers }
}

export function parts(requests: ServerRequest[] = []): PromptPart[] {
  return requests.flatMap(raw => {
    const req = prompt(raw)
    return req ? [{ type: "prompt", id: req.id, variant: req.variant, req }] : []
  })
}
