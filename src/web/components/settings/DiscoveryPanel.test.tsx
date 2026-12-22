import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DiscoveryPanel } from '@/components/settings/DiscoveryPanel.js'
import { discoveryAPI } from '@/services/discovery.js'

vi.mock('@/services/discovery.js', () => {
  const discoveryAPI = { get: vi.fn() }
  return {
    discoveryAPI,
    discoveryKey: (projectId?: string) => ['discovery', projectId],
  }
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function renderPanel(projectId?: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <DiscoveryPanel projectId={projectId} />
    </QueryClientProvider>,
  )
}

describe('DiscoveryPanel', () => {
  it('shows skill and external MCP source labels', async () => {
    vi.mocked(discoveryAPI.get).mockResolvedValue({
      cwd: '/repo',
      projectTrusted: true,
      skills: [
        { name: 'alpha', description: 'demo', source: 'project:.claude' },
        { name: 'global', source: 'user:.c0de' },
      ],
      mcpJson: {
        present: true,
        servers: [
          {
            name: 'ext',
            transport: 'stdio',
            command: 'npx',
            _source: 'project:.mcp.json',
          },
        ],
      },
    })
    renderPanel('p1')
    await waitFor(() => expect(screen.getAllByTestId('skill-row').length).toBe(2))
    expect(screen.getAllByTestId('skill-source')[0]?.textContent).toBe('project:.claude')
    expect(screen.getByTestId('external-mcp-row').textContent).toContain('ext')
    expect(screen.getByTestId('external-mcp-source').textContent).toBe('project:.mcp.json')
    expect(discoveryAPI.get).toHaveBeenCalledWith('p1')
  })

  it('warns when .mcp.json exists for an untrusted project', async () => {
    vi.mocked(discoveryAPI.get).mockResolvedValue({
      cwd: '/repo',
      projectTrusted: false,
      skills: [],
      mcpJson: { present: true, servers: [] },
    })
    renderPanel('p1')
    await waitFor(() => expect(screen.getByTestId('mcp-untrusted-notice')).toBeTruthy())
    expect(screen.getByTestId('mcp-untrusted-notice').textContent).toContain('尚未信任')
  })
})
