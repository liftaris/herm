import { describe, test, expect } from "bun:test"
import { act, createRef } from "react"
import { mountNode, until, MockGateway } from "./harness"
import { PromptCard, pending, type PromptCardHandle } from "../src/components/chat/PromptCard"
import type { PromptPart, Part } from "../src/types/message"

const approval = (over: Partial<Extract<PromptPart["req"], { variant: "approval" }>> = {}): PromptPart => ({
  type: "prompt", id: "a1", variant: "approval",
  req: { id: "a1", session_id: "test-sid", request_id: "approval-1", variant: "approval", command: "rm -rf /tmp/x", description: "recursive rm", ...over },
})

describe("PromptCard.Approval", () => {
  test("renders command + pattern_keys; 1..4/Enter/Esc dispatch answer", async () => {
    const gw = new MockGateway(); gw.ok = true
    const ref = createRef<PromptCardHandle>()
    const answers: string[] = []
    await using t = await mountNode(
      <PromptCard ref={ref}
        part={approval({ pattern_keys: ["rm_recursive", "tmp_write"] })}
        onAnswer={(_, label) => answers.push(label)} />,
      { gw },
    )
    const f = t.frame()
    expect(f).toContain("$ rm -rf /tmp/x")
    expect(f).toContain("recursive rm")
    expect(f).toContain("rm_recursive, tmp_write")
    expect(f).toContain("Allow once")
    expect(f).toContain("Deny")
    expect(f).toContain("Steer")

    act(() => ref.current!.feed({ name: "2" } as never))
    await t.settle()
    expect(gw.last("answer")?.params.choice).toBe("session")
    expect(answers).toEqual(["Allow this session"])
    // second send is ignored (done latch)
    act(() => ref.current!.feed({ name: "4" } as never))
    await t.settle()
    expect(gw.calls.filter(c => c.method === "answer").length).toBe(1)
  })

  test("←/→ wraps, Enter sends selection", async () => {
    const gw = new MockGateway(); gw.ok = true
    const ref = createRef<PromptCardHandle>()
    await using t = await mountNode(
      <PromptCard ref={ref} part={approval()} onAnswer={() => {}} />,
      { gw },
    )
    act(() => ref.current!.feed({ name: "left" } as never))
    act(() => ref.current!.feed({ name: "return" } as never))
    await t.settle()
    expect(gw.last("answer")?.params.choice).toBe("deny")
  })

  test("steer opens input, submits session.steer, and keeps approval pending", async () => {
    const gw = new MockGateway({ "session.steer": p => ({ status: "queued", text: p.text }) })
    gw.ok = true
    const ref = createRef<PromptCardHandle>()
    const answers: string[] = []
    await using t = await mountNode(
      <PromptCard ref={ref} part={approval()} onAnswer={(_, label) => answers.push(label)} />,
      { gw },
    )

    act(() => ref.current!.feed({ name: "s" } as never))
    await until(t, () => t.frame().includes("Enter steer"))
    await act(async () => { await t.keys.typeText("use ls first") })
    await until(t, () => t.frame().includes("use ls first"))
    act(() => t.keys.pressEnter())
    await until(t, () => t.gw.last("session.steer")?.params.text === "use ls first")

    expect(gw.last("answer")).toBeUndefined()
    expect(answers).toEqual([])
    expect(t.frame()).toContain("steer sent")
    expect(t.frame()).toContain("Deny")
  })

  test("steer input escape returns to approval without RPC", async () => {
    const gw = new MockGateway(); gw.ok = true
    const ref = createRef<PromptCardHandle>()
    await using t = await mountNode(
      <PromptCard ref={ref} part={approval()} onAnswer={() => {}} />,
      { gw },
    )

    act(() => ref.current!.feed({ name: "s" } as never))
    await until(t, () => t.frame().includes("Enter steer"))
    act(() => ref.current!.feed({ name: "escape" } as never))
    await until(t, () => t.frame().includes("s steer"))

    expect(gw.last("session.steer")).toBeUndefined()
    expect(gw.last("answer")).toBeUndefined()
  })


  test("answered approval and secret outcomes preserve safe context only", async () => {
    await using t = await mountNode(
      <box flexDirection="column">
        <PromptCard part={{
          ...approval({ command: "cat /etc/shadow", description: "read shadow" }),
          answered: { label: "Deny", ok: false, at: 0, question: "read shadow" },
        }} onAnswer={() => {}} />
        <PromptCard part={{
          type: "prompt", id: "s1", variant: "secret",
          req: { variant: "secret", id: "s1", session_id: "test-sid", prompt: "paste token hunter2", env_var: "API_KEY" },
          answered: { label: "(provided)", ok: true, at: 0, question: "Secret: API_KEY" },
        }} onAnswer={() => {}} />
      </box>,
    )
    const f = t.frame()
    expect(f).toContain("read shadow")
    expect(f).not.toContain("cat /etc/shadow")
    expect(f).toContain("API_KEY (provided)")
    expect(f).not.toContain("hunter2")
    expect(f).not.toContain("paste token")
  })
})

describe("PromptCard.Clarify", () => {
  test("choice list: ↓ + Enter sends; 'Other' opens freeform", async () => {
    const gw = new MockGateway(); gw.ok = true
    const ref = createRef<PromptCardHandle>()
    const part: PromptPart = {
      type: "prompt", id: "c1", variant: "clarify",
      req: { variant: "clarify", id: "r1", session_id: "test-sid", questions: [{ qid: "q1", multi_select: false, question: "which?", choices: ["A", "B"] }] },
    }
    await using t = await mountNode(
      <PromptCard ref={ref} part={part} onAnswer={() => {}} />, { gw },
    )
    expect(t.frame()).toContain("which?")
    expect(t.frame()).toContain("Other")
    act(() => ref.current!.feed({ name: "down" } as never))
    act(() => ref.current!.feed({ name: "return" } as never))
    await t.settle()
    expect(gw.last("answer")?.params).toMatchObject({ id: "r1", answers: { q1: "B" }, outcome: "submitted" })
  })

  test("answered outcomes keep question and selected/freeform answers visible", async () => {
    const long = "write a concise status update that explains the work done without mentioning private implementation process details"
    await using t = await mountNode(
      <box flexDirection="column">
        <PromptCard part={{
          type: "prompt", id: "c1", variant: "clarify",
          req: { variant: "clarify", id: "r1", session_id: "test-sid", questions: [{ qid: "q1", multi_select: false, question: "which one?", choices: ["red", "blue"] }] },
          answered: { label: "blue", ok: true, at: 0, question: "which one?" },
        }} onAnswer={() => {}} />
        <PromptCard part={{
          type: "prompt", id: "c2", variant: "clarify",
          req: { variant: "clarify", id: "r2", session_id: "test-sid", questions: [{ qid: "q1", multi_select: false, question: long, choices: null }] },
          answered: { label: "Use the shorter terminal-friendly wording", ok: true, at: 0, question: long },
        }} onAnswer={() => {}} />
      </box>,
      { width: 90, height: 20 },
    )
    const f = t.frame()
    expect(f).toContain("which one?")
    expect(f).toContain("blue")
    expect(f).toContain("write a concise status update")
    expect(f).toContain("Use the shorter terminal-friendly wording")
  })

  test("single-question 'Other' opens freeform, Esc returns to choices, and Skip sends null", async () => {
    const gw = new MockGateway(); gw.ok = true
    const ref = createRef<PromptCardHandle>()
    const outcomes: Array<{ label: string; ok: boolean }> = []
    const part: PromptPart = {
      type: "prompt", id: "c-single", variant: "clarify",
      req: {
        variant: "clarify", id: "r-single", session_id: "test-sid",
        questions: [{ qid: "q0", multi_select: false, question: "Pick env", choices: ["prod", "staging"] }],
      },
    }
    await using t = await mountNode(
      <PromptCard ref={ref} part={part} onAnswer={(_, label, ok) => outcomes.push({ label, ok })} />,
      { gw },
    )
    expect(ref.current!.masked).toBe(false)

    act(() => ref.current!.feed({ name: "3" } as never))
    await until(t, () => ref.current!.masked === true)

    act(() => ref.current!.feed({ name: "escape" } as never))
    await until(t, () => ref.current!.masked === false)
    expect(gw.last("answer")).toBeUndefined()
    expect(t.frame()).toContain("1. prod")

    act(() => ref.current!.feed({ name: "4" } as never))
    await until(t, () => gw.last("answer") !== undefined)
    expect(gw.last("answer")?.params).toMatchObject({ id: "r-single", answers: { q0: null }, outcome: "submitted" })
    expect(outcomes).toEqual([{ label: "(skipped)", ok: false }])
  })

  test("batch clarify locks per qid, shows locked recap, toggles multi-select, and submits ordered summary", async () => {
    const locks: Array<Record<string, unknown>> = []
    const gw = new MockGateway({
      "clarify.lock": params => {
        locks.push(params)
        return { status: "ok", remaining: ["pending"] }
      },
    })
    gw.ok = true
    const ref = createRef<PromptCardHandle>()
    const outcomes: Array<{ label: string; ok: boolean }> = []
    const part: PromptPart = {
      type: "prompt", id: "c-batch", variant: "clarify",
      req: {
        variant: "clarify", id: "r-batch", session_id: "test-sid",
        questions: [
          { qid: "q0", multi_select: false, question: "Pick a branch", choices: ["main", "dev"] },
          { qid: "q1", multi_select: true, question: "Which targets?", choices: ["linux", "mac", "win"] },
          { qid: "q2", multi_select: false, question: "Extra note?", choices: null },
        ],
      },
    }
    await using t = await mountNode(
      <PromptCard ref={ref} part={part} onAnswer={(_, label, ok) => outcomes.push({ label, ok })} />,
      { gw },
    )
    expect(t.frame()).toContain("Pick a branch")
    expect(t.frame()).toContain("1/3")

    act(() => ref.current!.feed({ name: "1" } as never))
    await until(t, () => t.frame().includes("Which targets?"))
    expect(t.frame()).toContain("2/3 · ✓ main")
    expect(locks).toHaveLength(1)
    expect(locks[0]).toMatchObject({ request_id: "r-batch", question_id: "q0", answer: "main" })

    act(() => ref.current!.feed({ name: "space" } as never))
    act(() => ref.current!.feed({ name: "2" } as never))
    act(() => ref.current!.feed({ name: "3" } as never))
    act(() => ref.current!.feed({ name: "2" } as never))
    await until(t, () => t.frame().includes("[x] linux") && t.frame().includes("[x] win"))
    expect(t.frame()).not.toContain("[x] mac")

    act(() => ref.current!.feed({ name: "return" } as never))
    await until(t, () => t.frame().includes("Extra note?"))
    expect(t.frame()).toContain("3/3 · ✓ main, linux, win")
    expect(locks).toHaveLength(2)
    expect(locks[1]).toMatchObject({ request_id: "r-batch", question_id: "q1", answer: "linux, win" })

    await act(async () => { await t.keys.typeText("ship it") })
    await t.settle()
    act(() => t.keys.pressEnter())
    await until(t, () => gw.last("answer") !== undefined)
    expect(gw.last("answer")?.params).toMatchObject({
      id: "r-batch",
      answers: { q0: "main", q1: "linux, win", q2: "ship it" },
      outcome: "submitted",
    })
    expect(outcomes).toEqual([{ label: "main; linux, win; ship it", ok: true }])
  })

  test("batch clarify Esc cancels without overwriting unlocked qids and preserves locked recap", async () => {
    const gw = new MockGateway({
      "clarify.lock": () => ({ status: "ok", remaining: ["q1"] }),
    })
    gw.ok = true
    const ref = createRef<PromptCardHandle>()
    const outcomes: Array<{ label: string; ok: boolean }> = []
    const part: PromptPart = {
      type: "prompt", id: "c-cancel", variant: "clarify",
      req: {
        variant: "clarify", id: "r-cancel", session_id: "test-sid",
        questions: [
          { qid: "q0", multi_select: false, question: "First?", choices: ["alpha", "beta"] },
          { qid: "q1", multi_select: false, question: "Second?", choices: ["gamma", "delta"] },
        ],
      },
    }
    await using t = await mountNode(
      <PromptCard ref={ref} part={part} onAnswer={(_, label, ok) => outcomes.push({ label, ok })} />,
      { gw },
    )
    act(() => ref.current!.feed({ name: "1" } as never))
    await until(t, () => t.frame().includes("Second?"))

    act(() => ref.current!.feed({ name: "escape" } as never))
    await until(t, () => gw.last("answer") !== undefined)
    expect(gw.last("answer")?.params).toEqual({ id: "r-cancel", outcome: "cancelled" })
    expect(outcomes).toEqual([{ label: "alpha · (cancelled)", ok: false }])
  })

  test("defensively renders malformed, empty, legacy, and throwing prompt payloads without crashing TUI", async () => {
    const origErr = console.error
    console.error = () => {}
    try {
      const gw = new MockGateway(); gw.ok = true
      const brokenReq = {} as PromptPart["req"]
      Object.defineProperty(brokenReq, "variant", {
        get() { throw new Error("corrupt prompt getter") },
      })

      await using t = await mountNode(
        <box flexDirection="column">
          <text>TUI_ALIVE_SENTINEL</text>
          <PromptCard part={{
            type: "prompt", id: "m-batch-outcome", variant: "clarify",
            req: { variant: "clarify", id: "r-m1", session_id: "s", questions: [{ qid: "q0", question: "Batch q0", choices: ["a"], multi_select: false }] },
            answered: { label: "a", ok: true, at: 0 },
          }} onAnswer={() => {}} />
          <PromptCard part={{
            type: "prompt", id: "m-missing-question", variant: "clarify",
            req: { variant: "clarify", id: "r-m2", session_id: "s" } as unknown as PromptPart["req"],
            answered: { label: undefined as unknown as string, ok: false, at: 0 },
          }} onAnswer={() => {}} />
          <PromptCard part={{
            type: "prompt", id: "m-legacy-single", variant: "clarify",
            req: { variant: "clarify", id: "r-m3", session_id: "s", question: "Legacy prompt?", choices: ["x", "y"] } as unknown as PromptPart["req"],
          }} onAnswer={() => {}} />
          <PromptCard part={{
            type: "prompt", id: "m-empty-questions", variant: "clarify",
            req: { variant: "clarify", id: "r-m4", session_id: "s", questions: [] },
          }} onAnswer={() => {}} />
          <PromptCard part={{
            type: "prompt", id: "m-missing-req", variant: "clarify",
            req: undefined as unknown as PromptPart["req"],
          }} onAnswer={() => {}} />
          <PromptCard part={{
            type: "prompt", id: "m-throwing", variant: "clarify",
            req: brokenReq,
          }} onAnswer={() => {}} />
        </box>,
        { gw, width: 100, height: 36 },
      )
      const f = t.frame()
      expect(f).toContain("TUI_ALIVE_SENTINEL")
      expect(f).toContain("Batch q0")
      expect(f).toContain("(clarify)")
      expect(f).toContain("Legacy prompt?")
      expect(f).toContain("No valid questions in payload.")
      expect(f).toContain("Unsupported prompt (clarify)")
      expect(f).toContain("Prompt m-throwing failed to render: corrupt prompt getter")
    } finally {
      console.error = origErr
    }
  })
})

describe("pending()", () => {
  test("finds the latest unanswered prompt part across messages", () => {
    const parts = (...ps: Part[]) => ({ role: "assistant" as const, parts: ps })
    const a = approval()
    const done = { ...approval(), id: "a0", answered: { label: "x", ok: true, at: 0 } }
    expect(pending([parts(done)])).toBeNull()
    expect(pending([parts(done), parts({ type: "text", content: "hi", streaming: false }, a)])).toBe(a)
  })
})
