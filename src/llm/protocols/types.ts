import type { OpenAICompatConfig } from '../../shared/types/llm.js'
import type { StreamEvent } from '../schema/events.js'
import type { InternalRequest } from '../schema/messages.js'
import type { RouteDefaults } from '../schema/options.js'

type ProtocolBuildOptions = {
  compat?: OpenAICompatConfig
}

type ProtocolRouteConfig = {
  id: string
  provider: string
  baseURL: string
  apiKey: string
  headers?: () => Record<string, string>
  defaults?: RouteDefaults
  path?: string
}

type ProtocolRoute = {
  id: string
  provider: string
  protocol: string
  baseURL: string
  path: string
  headers: () => Record<string, string>
  auth: { type: 'bearer'; apiKey: string }
  defaults?: RouteDefaults
}

type ProtocolStepResult = {
  state: unknown
  events: StreamEvent[]
  done: boolean
}

type ProtocolModule = {
  protocol: string
  createRoute: (config: ProtocolRouteConfig) => ProtocolRoute
  buildBody: (request: InternalRequest, options?: ProtocolBuildOptions) => unknown
  parseChunk: (routeId: string, raw: string) => unknown
  initialStepState: () => unknown
  step: (state: unknown, chunk: unknown) => ProtocolStepResult
  finalizeStream: (state: unknown) => { events: StreamEvent[] }
}

export type {
  ProtocolBuildOptions,
  ProtocolModule,
  ProtocolRoute,
  ProtocolRouteConfig,
  ProtocolStepResult,
}
