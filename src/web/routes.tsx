import type { RoutePaths } from '@native-router/react'
import { createRoutes } from '@native-router/react'

const routes = createRoutes({
  children: [
    {
      path: '/',
      component: () => import('@/views/RootRedirect.js').then((m) => ({ default: m.RootRedirect })),
    },
    {
      path: '/projects/:projectId',
      component: () => import('@/views/ChatPage.js').then((m) => ({ default: m.ChatPage })),
    },
    {
      path: '/projects/:projectId/sessions/:sessionId',
      component: () => import('@/views/ChatPage.js').then((m) => ({ default: m.ChatPage })),
    },
    {
      path: '/projects/:projectId/kanban',
      component: () => import('@/views/KanbanPage.js').then((m) => ({ default: m.KanbanPage })),
    },
    {
      path: '/projects/:projectId/settings',
      component: () => import('@/views/SettingsPage.js').then((m) => ({ default: m.SettingsPage })),
    },
    {
      path: '/settings',
      component: () => import('@/views/SettingsPage.js').then((m) => ({ default: m.SettingsPage })),
    },
  ],
})

export type AppPaths = RoutePaths<typeof routes>

export type AppRoutes = typeof routes

export { routes }
