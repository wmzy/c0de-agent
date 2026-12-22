import type { ToolDef, ToolResult } from '../../shared/types/tool.js'
import type { PlanInput } from '../types.js'

const proposePlanTool: ToolDef = {
  name: 'propose_plan',
  description:
    'Submit a complete implementation plan for user approval (Plan mode). The user sees the plan and must approve it; approval switches the session back to normal mode and injects the plan as the next instruction. Rejection keeps Plan mode.',
  permission: 'ask',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['plan'],
    properties: {
      plan: {
        type: 'string',
        description:
          'Complete plan text: goal, files to change, ordered steps, risks, and verification commands.',
      },
    },
  },
  async execute(input, ctx): Promise<ToolResult> {
    const { plan } = input as PlanInput
    if (typeof plan !== 'string' || plan.trim().length === 0) {
      return { _tag: 'error', error: 'propose_plan: plan must be a non-empty string' }
    }
    if (!ctx.approvePlan) {
      return {
        _tag: 'error',
        error: 'propose_plan: plan approval is not available in this runtime',
      }
    }
    await ctx.approvePlan(ctx.session.id, plan.trim())
    return {
      _tag: 'success',
      output:
        'Plan approved and saved. The session is now in normal mode; execute the approved plan.',
      metadata: { planApproved: true },
    }
  },
}

export { proposePlanTool }
