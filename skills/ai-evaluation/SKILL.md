---
name: ai-evaluation
description: Integrate and maintain Draw Battle's AI drawing judge, provider abstraction, scoring rubric, structured output validation, retries, quota handling and evaluation persistence.
---

# AI Evaluation Skill

## Purpose

Evaluate two submitted drawings fairly and consistently against the same round word. The AI judge is part of the game's scoring system, so its output must be validated, reproducible enough to audit and safely handled when the provider is unavailable.

## Read before working

- `AGENTS.md`
- `GAME_RULES.md` — authoritative scoring rubric and failure behaviour
- `ARCHITECTURE.md` — provider boundary and evaluation flow
- `PRD.md` — budget and product constraints
- `IMPLEMENTATION_PLAN.md`

## Responsibilities

- Provider-independent judge interface
- Provider-specific API integration
- Prompt and rubric versioning
- Drawing/image preparation
- Structured response parsing and validation
- Score calculation and explanation handling
- Retry and duplicate-request protection
- Quota and provider-error handling
- Evaluation persistence and observability
- Test fixtures for judging quality

## Fairness and scoring

Use the scoring rubric defined in `GAME_RULES.md`:

| Criterion | Weight |
|---|---:|
| Recognizability | 40 |
| Key visual features | 30 |
| Relevance | 15 |
| Completeness | 15 |
| **Total** | **100** |

Rules:
- Evaluate both drawings against the same round word.
- Use the same model and rubric version for both players in a round.
- Keep criterion scores within their allowed ranges and ensure the total is valid.
- A blank drawing receives zero without making an AI provider call.
- An unrelated drawing is still evaluated using the rubric.
- Do not invent a score if the provider fails.
- Do not change the rubric weights or scoring semantics without updating `GAME_RULES.md` and the relevant tests.

## Architecture principles

### 1. Provider boundary

- Keep provider-specific request/response logic behind the provider-independent `DrawingJudge` contract (`server/src/modules/ai-judge/judge.contract.ts`).
- The game engine (`matchReveal.service.ts`, `matchResult.service.ts`, `matchStateMachine.ts`) must depend exclusively on `DrawingJudge`, never on NVIDIA or any provider SDK.
- Select the provider via server-side configuration (`AI_PROVIDER`, `AI_MODEL`, `NVIDIA_API_KEY`, `NVIDIA_BASE_URL` in root `.env`). Validate required provider config at server startup when AI judging is enabled.
- Current initial provider: **NVIDIA Nemotron 3.5 Super VL** (`nvidia/nemotron-3.5-super-vl-120b-a12b`) via `https://integrate.api.nvidia.com/v1/chat/completions` (OpenAI-compatible text + `image_url` + `response_format: { type: "json_schema" }` with `enable_thinking: false`), implemented in `server/src/modules/ai-judge/nvidia.provider.ts` with canonical `DrawingOperation[]` rasterization in `image-preparation.ts` and startup selection in `provider.factory.ts`.
- Keep credentials on the backend only (never `VITE_`-prefixed, never logged or returned to clients).
- Do not add another provider or paid fallback without explicit approval and an architecture decision.
- To add a future provider later: implement `DrawingJudge`, add provider-specific env config, register it in the `AI_PROVIDER` factory, and run the same contract/evaluation tests.

### 2. Input preparation

- Use the final submitted drawing, not a live/in-progress canvas.
- Ensure the submitted image excludes grid overlays and editor controls.
- Associate each evaluation with the correct match, round, player and target word.
- Validate file type, size and image availability before calling the provider.
- Avoid sending unnecessary personal or unrelated data.

### 3. Structured output

- Request a structured response that matches the application's evaluation schema (`judgeStructuredOutputSchema` in `server/src/modules/ai-judge/judge.schema.ts`).
- Validate the response at runtime before accepting it.
- Check criterion ranges, exact `totalScore` sum consistency, required fields, and allowed explanation length.
- Reject malformed, incomplete, refused, or out-of-range responses with `JudgeProviderError` failure classification (no clamping, fallback zeros, or score extraction from prose).
- Do not trust a model's free-form text as an authoritative score.
- Keep internal provider response data separate from the safe result sent to clients.

### 4. Retries and idempotency

- Follow the maximum of three total attempts defined in `GAME_RULES.md`.
- Record attempt/status information so retries are visible and controlled.
- Prevent duplicate requests from applying duplicate scores.
- Use a stable evaluation identity for each player submission and round.
- Apply a validated result to the match exactly once.
- If all attempts fail, preserve drawings and match state and provide the documented retry path.
- Do not create an unbounded retry loop.

### 5. Budget and quotas

- Respect the project's strict ₹100–₹200 maximum budget.
- Prefer free tiers, but verify current provider quotas and terms before relying on them.
- Keep demo mode simulated; it must not consume live AI quota.
- Avoid unnecessary calls, repeated evaluation of the same submission and oversized image payloads.
- Do not silently switch to paid usage when a quota is exhausted.
- Surface a clear recoverable error when the provider is unavailable or quota-limited.

### 6. Quality, prompt versioning, and observability

- Version the prompt/rubric configuration (`JUDGE_PROMPT_VERSION` in `server/src/modules/ai-judge/judge.prompt.ts`, currently `'v1'`) and increment it whenever prompt instructions, rubric guidance, or difficulty expectations change.
- Keep enough non-sensitive metadata to diagnose failures and compare judge behaviour.
- Do not log secrets or unnecessary drawing/user data.
- Maintain a small test set covering clear, ambiguous, incomplete, blank and unrelated drawings.
- Review whether scores are consistent and understandable before changing the rubric.
- Treat model output as an estimate, not objective truth; avoid claims of perfect accuracy.

## Common mistakes to avoid

- Calling the provider directly from frontend code.
- Exposing the API key in a Vite environment variable.
- Trusting unvalidated model output.
- Using different models or rubric versions for the two players in one round.
- Calling the AI for a blank drawing.
- Applying a score more than once after a retry.
- Silently inventing a fallback score when the provider fails.
- Retrying indefinitely.
- Sending the drawing grid or editor UI as part of the evaluated image.
- Enabling paid fallback without user approval.

## Testing checklist

- [ ] Provider credentials are backend-only.
- [ ] Provider implementation is isolated behind the judge interface.
- [ ] Blank drawing returns zero without an API call.
- [ ] Valid response passes schema and score-range validation.
- [ ] Malformed response is rejected safely.
- [ ] Criterion scores and total are consistent.
- [ ] Both players use the same model/rubric version for a round.
- [ ] Unrelated and ambiguous drawings are still evaluated.
- [ ] Provider timeout, server error and quota exhaustion are handled.
- [ ] Retry limit is enforced.
- [ ] Duplicate requests cannot apply a score twice.
- [ ] Failed evaluation preserves drawing and match state.
- [ ] Demo mode never calls the live provider.
- [ ] Logs do not contain credentials or unnecessary personal data.

## Completion criteria

An AI-evaluation task is complete only when the provider boundary is respected, output is schema-validated, rubric and retry rules are enforced, failures preserve match state, budget safeguards remain intact and tests cover both valid and failure responses.
