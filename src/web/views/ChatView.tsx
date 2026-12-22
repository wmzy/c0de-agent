import { css } from '@linaria/core'
import { TypedLink, useRouter } from '@native-router/react'
import { useEffect, useMemo, useState } from 'react'
import { Logo } from '@/components/Logo.js'
import { useConfig } from '@/contexts/ConfigContext.js'
import { useFileSelection } from '@/contexts/FileSelectionContext.js'
import { useFileReference } from '@/contexts/ReferenceContext.js'
import { type FailedSend, failedSendReason } from '@/hooks/failedSendReason.js'
import { pendingFirstMessage } from '@/hooks/pendingFirstMessage.js'
import { useComposerDefaults } from '@/hooks/useComposerDefaults.js'
import { useCreateSession } from '@/hooks/useSession.js'
import { useSupportsVision } from '@/hooks/useSupportsVision.js'
import { navigateTo } from '@/navigateTo.js'
import type { AppPaths } from '@/routes.js'
import { messageOf } from '@/utils/errors.js'
import { useAgents, useComposerBar } from '@/views/_shared/ComposerBar.js'
import { LoadError } from '@/views/_shared/errorState.js'
import { chatSendOptions } from '@/views/_shared/sendOptions.js'
import { Chat, type SendPayload } from '@/views/Chat.js'
import { ChatSession } from '@/views/ChatSession.js'

const setupBanner = css`
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  border-bottom: 1px solid color-mix(in srgb, var(--haze-color-warning) 45%, transparent);
  background: color-mix(in srgb, var(--haze-color-warning) 10%, transparent);
  font-size: 13px;
  color: var(--haze-color-text);

  & > a {
    /* --c0de-primary-on-tint 而非 --haze-color-primary：见 global.ts 的
     * 定义——primary 蓝铺在本横幅自身的 warning 10% 淡底上时对比不足
     * （light 态 4.24 < AA 4.5），该 token 只压 light 态明度，dark 态
     * 仍沿用 primary 本身。 */
    color: var(--c0de-primary-on-tint);
    text-decoration: none;
    border: 1px solid currentColor;
    border-radius: 6px;
    padding: 3px 12px;
    font-size: 12px;
    flex-shrink: 0;
    &:hover {
      background: color-mix(in srgb, currentColor 10%, transparent);
    }
  }
`

export function SetupBanner({ projectId }: { projectId?: string }) {
  const { config, loading } = useConfig(projectId)
  if (loading || !config) return null
  const hasProvider = (config.providers ?? []).length > 0
  if (hasProvider) return null
  return (
    <div className={setupBanner} data-testid="setup-banner">
      <span>尚未配置 AI 服务（Provider / API Key），无法开始对话</span>
      {projectId ? (
        <TypedLink<AppPaths> to="/projects/:projectId/settings" params={{ projectId }}>
          去设置
        </TypedLink>
      ) : (
        <TypedLink<AppPaths> to="/settings">去设置</TypedLink>
      )}
    </div>
  )
}

const historyErrorPos = css`
  margin-block: auto;
`

export function ChatHistoryError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <LoadError
      center
      className={historyErrorPos}
      title="历史消息加载失败"
      detail={message || '请稍后重试。'}
      onRetry={onRetry}
      retryTestId="chat-history-retry"
      testId="chat-history-error"
    />
  )
}

const skeletonStream = css`
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px;
  overflow-y: auto;
`

const skeletonBar = css`
  height: 12px;
  border-radius: 6px;
  background: var(--haze-color-bg-subtle);
  animation: skeletonPulse 1.5s ease-in-out infinite;

  @keyframes skeletonPulse {
    0%,
    100% {
      opacity: 0.45;
    }
    50% {
      opacity: 1;
    }
  }
`

const welcomeWrap = css`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20px;
  padding: 24px 16px 32px;
  /* margin-block:auto 吸收滚动容器剩余空间实现居中；内容超高时不像 justify-content:center 那样裁掉顶部 */
  margin-block: auto;
`

const welcomeSub = css`
  margin: 0;
  font-size: 13px;
  color: var(--haze-color-text-secondary);
  text-align: center;
`

const exampleGrid = css`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 220px));
  gap: 10px;
  justify-content: center;
  width: 100%;
  max-width: 480px;
`

const exampleCard = css`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg);
  cursor: pointer;
  text-align: left;
  transition: border-color 0.12s ease, background-color 0.12s ease, transform 0.12s ease,
    box-shadow 0.12s ease;

  &:hover {
    background: var(--haze-color-bg-subtle);
    border-color: color-mix(in srgb, var(--haze-color-primary) 40%, var(--haze-color-border));
    transform: translateY(-1px);
    box-shadow: var(--haze-shadow-md);
  }

  &:active {
    transform: translateY(0);
    box-shadow: none;
  }
`

const cardTitle = css`
  font-size: 13px;
  font-weight: 500;
  color: var(--haze-color-text);
`

const cardDesc = css`
  font-size: 12px;
  color: var(--haze-color-text-secondary);
`

const welcomeHint = css`
  margin: 0;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
`

export const EXAMPLE_TASKS = [
  {
    title: '解释这个项目的架构',
    desc: '梳理模块、数据流与关键设计',
    prompt: '解释这个项目的架构：主要模块、数据流和关键设计决策',
  },
  {
    title: '为当前项目修一个 bug',
    desc: '定位根因，修复并补回归测试',
    prompt: '帮我修一个 bug：先定位根因，修复后补充回归测试验证',
  },
  {
    title: '写一个新功能并补测试',
    desc: '实现功能，一步到位补单测',
    prompt: '帮我实现一个新功能，完成后补充对应的单元测试',
  },
  {
    title: '审查最近的改动',
    desc: '检查最近提交，指出问题',
    prompt: '审查最近一次提交的改动，指出问题并给出改进建议',
  },
]

export function ChatWelcome() {
  const fileRef = useFileReference()
  return (
    <div className={welcomeWrap} data-testid="chat-welcome">
      <Logo />
      <p className={welcomeSub}>描述你想做的事，我会读代码、改文件、跑命令，直到完成</p>
      <div className={exampleGrid}>
        {EXAMPLE_TASKS.map((task) => (
          <button
            key={task.title}
            type="button"
            className={exampleCard}
            data-testid="welcome-card"
            onClick={() => fileRef?.insertPromptText?.(task.prompt)}
          >
            <span className={cardTitle}>{task.title}</span>
            <span className={cardDesc}>{task.desc}</span>
          </button>
        ))}
      </div>
      <p className={welcomeHint}>输入 / 查看命令，@ 引用文件</p>
    </div>
  )
}

export function ChatSkeleton() {
  return (
    <div className={skeletonStream} aria-busy="true" data-testid="chat-skeleton">
      <div className={skeletonBar} style={{ width: '40%', height: 16 }} />
      <div className={skeletonBar} style={{ width: '68%' }} />
      <div className={skeletonBar} style={{ width: '55%' }} />
      <div className={skeletonBar} style={{ width: '72%', height: 44, borderRadius: 10 }} />
      <div className={skeletonBar} style={{ width: '45%' }} />
      <div className={skeletonBar} style={{ width: '60%' }} />
    </div>
  )
}

export function ChatView({
  projectId,
  sessionId,
  terminalToggle,
}: {
  projectId: string
  sessionId: string | null
  terminalToggle?: { open: boolean; onToggle: () => void }
}) {
  if (!sessionId) return <DraftSession projectId={projectId} terminalToggle={terminalToggle} />
  return <ChatSession projectId={projectId} sessionId={sessionId} terminalToggle={terminalToggle} />
}

function DraftSession({
  projectId,
  terminalToggle,
}: {
  projectId: string
  terminalToggle?: { open: boolean; onToggle: () => void }
}) {
  const router = useRouter()
  const createSession = useCreateSession()
  const hasUnsavedEdits = useFileSelection().hasUnsavedEdits ?? (() => false)
  const { selection, setSelection, enabledTools, setEnabledTools, agentName, setAgentName } =
    useComposerDefaults(projectId)
  const supportsVision = useSupportsVision(projectId, selection)
  const { data: agentsData } = useAgents()
  const [creating, setCreating] = useState(false)
  const composerBar = useComposerBar({
    projectId,
    agentName,
    onAgentNameChange: setAgentName,
    selection,
    onSelectionChange: setSelection,
    enabledTools,
    onEnabledToolsChange: setEnabledTools,
    disabled: creating,
  })
  const [error, setError] = useState<string | null>(null)
  const [restored, setRestored] = useState<FailedSend | null>(null)
  useEffect(() => {
    const carried = failedSendReason.take(projectId)
    if (!carried) return
    setError(carried.reason)
    setRestored(carried)
  }, [projectId])
  const restoreDraft = useMemo(
    () => (restored ? { prompt: restored.payload.prompt, images: restored.payload.images } : null),
    [restored],
  )

  const handleSend = async (payload: SendPayload) => {
    setError(null)
    if (hasUnsavedEdits()) {
      setError(
        '消息没有发出：预览面板里有未保存的文件修改，离开当前页面会丢弃它们。请先保存或放弃这些修改，再发送。',
      )
      return false
    }
    setCreating(true)
    const opts = chatSendOptions(selection, agentName, enabledTools, payload)
    try {
      const session = await createSession.mutateAsync({ projectId })
      pendingFirstMessage.set(session.id, { text: payload.text, opts, prompt: payload.prompt })
      navigateTo(router, '/projects/:projectId/sessions/:sessionId', {
        params: { projectId, sessionId: session.id },
      })
      return true
    } catch (err) {
      setCreating(false)
      const reason = messageOf(err)
      setError(reason ? `创建会话失败：${reason}` : '创建会话失败，请确认服务仍在运行后重试')
      return false
    }
  }

  return (
    <Chat
      projectId={projectId}
      agents={agentsData?.agents ?? []}
      timeline={[]}
      isStreaming={false}
      creating={creating}
      usage={null}
      error={error}
      pendingPermission={null}
      onSend={handleSend}
      restoreDraft={restoreDraft}
      onAbort={() => {}}
      onConfirm={() => {}}
      emptyState={<ChatWelcome />}
      terminalToggle={terminalToggle}
      modelBar={composerBar.modelBar}
      toolToggle={composerBar.toolToggle}
      topPanel={<SetupBanner projectId={projectId} />}
      supportsVision={supportsVision}
    />
  )
}
