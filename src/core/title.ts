import type { DB } from '../db/client.js'
import { chat as defaultChat } from '../llm/provider.js'
import type { Registry } from '../llm/registry.js'
import { fallbackChatOptions } from '../llm/routing.js'
import { updateSessionTitle } from '../session/session.js'
import type { ChatMessage, ChatRequest } from '../shared/types/llm.js'
import { errorMessage, truncateHead } from '../shared/utils/string.js'
import type { Config } from './config.js'
import { getLogger } from './logger.js'
import { createLlmUsageListener } from './side-usage.js'

const logger = getLogger('core.title')

const DEFAULT_SESSION_TITLE = 'New Session'

const TITLE_MAX_LENGTH = 100

const TITLE_PROMPT = `You are a title generator. You output ONLY a thread title. Nothing else.

<task>
Generate a brief title that would help the user find this conversation later.

Follow all rules in <rules>
Use the <examples> so you know what a good title looks like.
Your output must be:
- A single line
- ≤50 characters
- No explanations
</task>

<rules>
- you MUST use the same language as the user message you are summarizing
- Title must be grammatically correct and read naturally - no word salad
- Never include tool names in the title (e.g. "read tool", "bash tool", "edit tool")
- Focus on the main topic or question the user needs to retrieve
- Vary your phrasing - avoid repetitive patterns like always starting with "Analyzing"
- When a file is mentioned, focus on WHAT the user wants to do WITH the file, not just that they shared it
- Keep exact: technical terms, numbers, filenames, HTTP codes
- Remove: the, this, my, a, an
- Never assume tech stack
- Never use tools
- NEVER respond to questions, just generate a title for the conversation
- The title should NEVER include "summarizing" or "generating" when generating a title
- DO NOT SAY YOU CANNOT GENERATE A TITLE OR COMPLAIN ABOUT THE INPUT
- Always output something meaningful, even if the input is minimal.
- If the user message is short or conversational (e.g. "hello", "lol", "what's up", "hey"):
  → create a title that reflects the user's tone or intent (such as Greeting, Quick check-in, Light chat, Intro message, etc.)
</rules>

<examples>
"debug 500 errors in production" → Debugging production 500 errors
"refactor user service" → Refactoring user service
"why is app.js failing" → app.js failure investigation
"implement rate limiting" → Rate limiting implementation
"how do I connect postgres to my API" → Postgres API connection
"best practices for React hooks" → React hooks best practices
"@src/auth.ts can you add refresh token support" → Auth refresh token support
"@utils/parser.ts this is broken" → Parser bug fix
"look at @config.json" → Config review
"@App.tsx add dark mode toggle" → Dark mode toggle in App
</examples>`

type ChatFn = typeof defaultChat

type TitleDeps = {
  db: DB
  llmRegistry: Registry
  config: Config
  projectId?: string | null
  chatFn?: ChatFn
}

function resolveTitleModel(
  config: Config,
  chatProvider: string,
  chatModel: string,
): { provider: string; model: string } {
  const smol = config.roleRouting?.smol
  if (smol) return { provider: smol.provider, model: smol.model }
  return { provider: chatProvider, model: chatModel }
}

function firstNonEmptyLine(text: string): string | null {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0)
  return line ?? null
}

function truncateTitle(line: string): string {
  return truncateHead(line, TITLE_MAX_LENGTH, '...')
}

function cleanTitle(raw: string): string {
  const noThink = raw.replace(/<think>[\s\S]*?<\/think>\s*/g, '')
  const firstLine = firstNonEmptyLine(noThink)
  return firstLine === null ? '' : truncateTitle(firstLine)
}

function isDefaultTitle(title: string): boolean {
  return title === DEFAULT_SESSION_TITLE
}

async function generateSessionTitle(
  deps: TitleDeps,
  sessionId: string,
  firstMessage: string,
  chatProvider: string,
  chatModel: string,
): Promise<void> {
  const { db, llmRegistry, config, projectId, chatFn = defaultChat } = deps
  try {
    const { provider, model } = resolveTitleModel(config, chatProvider, chatModel)
    const messages: ChatMessage[] = [
      { role: 'user', content: `Generate a title for this conversation:\n${firstMessage}` },
    ]
    const request: ChatRequest = {
      model,
      messages,
      stream: true,
      system: TITLE_PROMPT,
    }
    const onUsage = createLlmUsageListener({
      db,
      sessionId,
      projectId: projectId ?? null,
      registry: llmRegistry,
      domain: 'title',
    })
    const text = await chatFn(
      { registry: llmRegistry },
      request,
      { provider, model, ...fallbackChatOptions(config, provider, model, llmRegistry) },
      { onUsage },
    )
    const title = cleanTitle(text)
    if (title.length === 0) return
    await updateSessionTitle(db, sessionId, title)
  } catch (e) {
    logger.warn(`[title] generateSessionTitle failed: ${errorMessage(e)}`)
    await fallbackTitleFromMessage(db, sessionId, firstMessage)
  }
}

async function fallbackTitleFromMessage(
  db: DB,
  sessionId: string,
  firstMessage: string,
): Promise<void> {
  const firstLine = firstNonEmptyLine(firstMessage)
  if (firstLine === null) return
  await updateSessionTitle(db, sessionId, truncateTitle(firstLine)).catch(() => {})
}

export { DEFAULT_SESSION_TITLE, generateSessionTitle, isDefaultTitle }
