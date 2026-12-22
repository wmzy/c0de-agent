import { describe, expect, it, vi } from 'vitest'

vi.mock('./highlight.js', () => ({
  highlightCode: vi.fn(async (code: string, lang: string) => {
    if (lang === 'fail') throw new Error('highlight unavailable')
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    return `<pre data-mock-lang="${esc(lang)}">${esc(code)}</pre>`
  }),
}))

const { renderMarkdown, renderMarkdownSync, renderMarkdownCached, markdownCacheSize } =
  await import('@/utils/markdown.js')

describe('renderMarkdown', () => {
  it('代码块被正确高亮，绝不字符串化为 [object Promise]', async () => {
    const md = '分析项目结构\n\n```bash\nfind . -type f\n```\n\n完成'
    const html = await renderMarkdown(md)
    expect(html).not.toContain('[object Promise]')
    expect(html).toContain('code-block')
    expect(html).toContain('find . -type f')
  })

  it('多个代码块全部被高亮，无 [object Promise] 残留', async () => {
    const md = [
      '```bash\nfind .\n```',
      '```bash\nls -la\n```',
      '```bash\ncat package.json\n```',
    ].join('\n\n')
    const html = await renderMarkdown(md)
    const promiseCount = (html.match(/\[object Promise\]/g) || []).length
    expect(promiseCount).toBe(0)
    expect(html).toContain('find .')
    expect(html).toContain('ls -la')
    expect(html).toContain('cat package.json')
  })

  it('普通文本与行内代码正常渲染', async () => {
    const html = await renderMarkdown('这是 **粗体** 和 `inline code`')
    expect(html).toContain('<strong>粗体</strong>')
    expect(html).toContain('<code>inline code</code>')
    expect(html).not.toContain('[object Promise]')
  })

  it('renderMarkdownSync 同步渲染不含高亮但无 [object Promise]', () => {
    const html = renderMarkdownSync('```bash\nfind .\n```')
    expect(html).not.toContain('[object Promise]')
  })

  it('转义代码块语言属性，阻断属性越界注入', async () => {
    const md = '```x"><img src=x onerror=alert(1)>\nbody\n```'
    const html = await renderMarkdown(md)
    expect(html).toContain('code-block')
    expect(html).not.toContain('<img')
    expect(html).toContain('data-lang="x&quot;&gt;&lt;img')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('高亮失败 fallback 路径转义代码文本，阻断脚本注入', async () => {
    const md = '```fail\n<script>alert(1)</script>\n```'
    const html = await renderMarkdown(md)
    expect(html).toContain('code-block')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })
})

describe('未受信 HTML 与 URL 注入', () => {
  it('块级原始 HTML 转义为文本，不产生可执行元素', async () => {
    const html = await renderMarkdown(
      '<img src=x onerror="alert(1)">\n\n<div onclick="alert(2)">b</div>',
    )
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<div onclick')
    expect(html).toContain('&lt;img src=x onerror=')
  })

  it('行内原始 HTML（含 script 与 javascript: 锚点）转义为文本', async () => {
    const html = await renderMarkdown(
      'text <script>alert(1)</script> and <a href="javascript:alert(2)">x</a> end',
    )
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('javascript:alert(2)">x')
    expect(html).toContain('&lt;script&gt;')
  })

  it('markdown 链接的危险 scheme 降级为纯文本（含实体/大小写混淆）', async () => {
    const dangerous = [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'java&#115;cript:alert(1)',
      '&#106;avascript:alert(1)',
      'javascript&#58;alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    ]
    for (const href of dangerous) {
      const html = await renderMarkdown(`[click](${href})`)
      expect(html, href).not.toContain('<a href')
      expect(html, href).toContain('click')
    }
  })

  it('图片的危险 scheme 降级为 alt 文本', async () => {
    const html = await renderMarkdown('![alt](javascript:alert(1))')
    expect(html).not.toContain('<img')
    expect(html).toContain('alt')
  })

  it('安全链接保持可点击（http/相对/锚点/内部 scheme）', async () => {
    const safe: Array<[string, string]> = [
      ['[a](https://example.com/x)', 'href="https://example.com/x"'],
      ['[a](./rel.md)', 'href="./rel.md"'],
      ['[a](#anchor)', 'href="#anchor"'],
      ['[a](skill://foo)', 'href="skill://foo"'],
      ['[a](mailto:x@y.z)', 'href="mailto:x@y.z"'],
    ]
    for (const [md, expectHref] of safe) {
      const html = await renderMarkdown(md)
      expect(html, md).toContain(expectHref)
    }
  })

  it('链接在新标签页打开，且不把 opener 交给目标页', async () => {
    const html = await renderMarkdown('[示例站点](https://example.com/docs)')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noreferrer"')
    expect(html).toContain('href="https://example.com/docs"')
  })

  it('新标签页属性不影响安全的本地/内部链接，也不吃掉行内格式', async () => {
    for (const md of ['[a](./rel.md)', '[a](#anchor)', '[a](omp://docs)']) {
      expect(await renderMarkdown(md), md).toContain('target="_blank"')
    }
    expect(await renderMarkdown('[**粗** 与 `码`](https://example.com/x)')).toContain(
      '<strong>粗</strong>',
    )
    expect(renderMarkdownSync('[a](https://example.com/x)')).toContain('target="_blank"')
  })

  it('renderMarkdownSync 同口径：原始 HTML 与危险 scheme 同样被拦截', () => {
    const html = renderMarkdownSync('<img src=x onerror=alert(1)>\n\n[click](javascript:alert(1))')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<a href')
    expect(html).toContain('&lt;img')
  })
})

describe('renderMarkdownCached', () => {
  it('相同内容命中缓存，不再重复高亮', async () => {
    const { highlightCode } = await import('@/utils/highlight.js')
    const mocked = vi.mocked(highlightCode)
    mocked.mockClear()
    const md = '```ts\nconst a = 1\n```'
    await renderMarkdownCached(md)
    await renderMarkdownCached(md)
    expect(mocked).toHaveBeenCalledTimes(1)
  })

  it('缓存容量有界：插入超上限后驱逐最旧，size 不超过上限', async () => {
    for (let i = 0; i < 250; i += 1) {
      await renderMarkdownCached(`unique-${i}`)
    }
    expect(markdownCacheSize()).toBeLessThanOrEqual(200)
  })
})
