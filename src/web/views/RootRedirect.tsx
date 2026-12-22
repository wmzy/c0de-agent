import { css } from '@linaria/core'
import { TypedLink, useRouter } from '@native-router/react'
import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { TopBar } from '@/components/TopBar.js'
import { navigateTo } from '@/navigateTo.js'
import type { AppPaths } from '@/routes.js'
import { currentProjectQueryOptions } from '@/services/project.js'
import { messageOf } from '@/utils/errors.js'
import { centeredHint, LoadError } from '@/views/_shared/errorState.js'
import { Layout } from '@/views/Layout.js'

const errorFill = css`
  flex: 1;
`

const errorLink = css`
  color: var(--haze-color-primary);
  text-decoration: none;
  padding: 8px 16px;
  border: 1px solid var(--haze-color-primary);
  border-radius: 6px;
`

export function RootRedirect() {
  const router = useRouter()
  const { data: project, isLoading, isError, error } = useQuery(currentProjectQueryOptions())

  useEffect(() => {
    if (project) navigateTo(router, '/projects/:projectId', { params: { projectId: project.id } })
  }, [project, router])

  if (isLoading) {
    return (
      <Layout header={<TopBar />} main={<div className={centeredHint}>正在解析当前项目…</div>} />
    )
  }
  if (isError || !project) {
    const message = error ? messageOf(error) : '无法解析当前项目，请前往设置确认工作区配置。'
    return (
      <Layout
        header={<TopBar />}
        main={
          <LoadError center alert={false} icon="⚠️" detail={message} className={errorFill}>
            <TypedLink<AppPaths> to="/settings" className={errorLink}>
              前往设置
            </TypedLink>
          </LoadError>
        }
      />
    )
  }
  return null
}
