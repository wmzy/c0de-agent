import { css } from '@linaria/core'
import { useQuery } from '@tanstack/react-query'
import { hint, section, sectionTitle } from '@/components/settings/styles.js'
import { discoveryAPI, discoveryKey } from '@/services/discovery.js'
import { messageOfOr } from '@/utils/errors.js'

const list = css`
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 8px 0;
`

const row = css`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  font-size: 13px;
`

const sourceBadge = css`
  flex-shrink: 0;
  padding: 1px 6px;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  color: var(--haze-color-text-secondary);
  font-size: 11px;
`

const subTitle = css`
  margin: 10px 0 2px;
  color: var(--haze-color-text-secondary);
  font-size: 12px;
  font-weight: 500;
`

const notice = css`
  margin: 6px 0;
  font-size: 12px;
  color: var(--haze-color-warning);
`

const errorText = css`
  margin-bottom: 8px;
  color: var(--haze-color-error, #c62828);
  font-size: 13px;
`

function DiscoveryPanel({ projectId }: { projectId?: string | null }) {
  const id = projectId ?? undefined
  const query = useQuery({
    queryKey: discoveryKey(id),
    queryFn: () => discoveryAPI.get(id),
  })
  const data = query.data

  return (
    <div className={section}>
      <h2 className={sectionTitle}>技能与外部发现</h2>
      <div className={hint}>
        项目被信任后会加载 .claude / .codex / .agents 下发现的技能，以及 .mcp.json 中的 MCP
        服务器（均纳入信任指纹，修改后需重新信任）。
      </div>
      {query.error ? (
        <div className={errorText} role="alert">
          {messageOfOr(query.error, '读取发现配置失败')}
        </div>
      ) : null}
      {query.isLoading ? <div className={hint}>正在读取…</div> : null}
      {data ? (
        <>
          <div className={subTitle}>已发现技能</div>
          {data.skills.length === 0 ? (
            <div className={hint}>未发现技能。</div>
          ) : (
            <div className={list}>
              {data.skills.map((skill) => (
                <div
                  key={`${skill.source ?? 'skill'}:${skill.name}`}
                  className={row}
                  data-testid="skill-row"
                >
                  <span>{skill.name}</span>
                  {skill.description ? (
                    <span className={sourceBadge}>{skill.description}</span>
                  ) : null}
                  {skill.source ? (
                    <span className={sourceBadge} data-testid="skill-source">
                      {skill.source}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          )}
          <div className={subTitle}>外部 MCP（.mcp.json）</div>
          {data.mcpJson.present && !data.projectTrusted ? (
            <div className={notice} data-testid="mcp-untrusted-notice">
              检测到 .mcp.json，但当前项目尚未信任：服务器未加载；信任项目后生效。
            </div>
          ) : null}
          {data.mcpJson.servers.length > 0 ? (
            <div className={list}>
              {data.mcpJson.servers.map((server) => (
                <div key={server.name} className={row} data-testid="external-mcp-row">
                  <span>{server.name}</span>
                  <span className={sourceBadge}>{server.transport}</span>
                  {server._source ? (
                    <span className={sourceBadge} data-testid="external-mcp-source">
                      {server._source}
                    </span>
                  ) : null}
                  <span className={sourceBadge}>{server.url ?? server.command ?? ''}</span>
                </div>
              ))}
            </div>
          ) : null}
          {!data.mcpJson.present ? <div className={hint}>未发现 .mcp.json。</div> : null}
        </>
      ) : null}
    </div>
  )
}

export { DiscoveryPanel }
