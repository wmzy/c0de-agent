import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { PlanPanel } from '@/components/session/PlanPanel.js'

afterEach(cleanup)

describe('PlanPanel', () => {
  it('renders the approved plan text under a collapsible summary', () => {
    render(<PlanPanel plan={'1. edit a.ts\n2. run pnpm test'} />)
    const panel = screen.getByTestId('plan-panel')
    expect(panel.textContent).toContain('已批准的计划')
    expect(panel.textContent).toContain('1. edit a.ts')
    expect(panel.textContent).toContain('2. run pnpm test')
  })
})
