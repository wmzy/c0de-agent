import path from 'node:path'
import react from '@vitejs/plugin-react'
import wyw from '@wyw-in-js/vite'
import type { Plugin } from 'vite'
import { defineConfig, loadEnv } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

function honoApiPlugin(): Plugin {
  return {
    name: 'c0de-hono-api',
    configureServer(server) {
      for (const [key, value] of Object.entries(
        loadEnv(server.config.mode, process.cwd(), ['C0DE_']),
      )) {
        process.env[key] = value
      }

      let closeDev: (() => Promise<void>) | null = null

      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api')) {
          next()
          return
        }
        try {
          const dev = await server.ssrLoadModule(path.resolve(__dirname, 'src/server/dev.ts'))
          const app = await dev.getDevApp()
          if (!closeDev) closeDev = dev.closeDevApp
          await dev.handleApiRequest(app, req, res)
        } catch (err) {
          console.error('[c0de-hono-api] error:', err)
          if (!res.headersSent) {
            res.statusCode = 500
            res.setHeader('Content-Type', 'application/json')
          }
          res.end(JSON.stringify({ error: 'Internal Server Error', message: String(err) }))
        }
      })

      server.httpServer?.on('upgrade', async (req, socket, head) => {
        const url = new URL(req.url ?? '', `http://${req.headers.host ?? 'localhost'}`)
        if (!url.pathname.startsWith('/api/terminal/')) return

        const match = url.pathname.match(/^\/api\/terminal\/([^/]+)\/ws$/)
        if (!match) {
          socket.destroy()
          return
        }

        try {
          const dev = await server.ssrLoadModule(path.resolve(__dirname, 'src/server/dev.ts'))
          const ctx = await dev.getDevCtx()
          const ptyId = match[1]

          const origin = req.headers.origin
          const { isAllowedOrigin } = await server.ssrLoadModule(
            path.resolve(__dirname, 'src/server/middleware/cors.ts'),
          )
          if (origin && !isAllowedOrigin(origin, ctx.config.security.allowedOrigins)) {
            socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
            socket.destroy()
            return
          }

          const expectedToken = ctx.authToken
          if (expectedToken) {
            const token = url.searchParams.get('token')
            if (token !== expectedToken) {
              socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
              socket.destroy()
              return
            }
          }

          const { WebSocketServer } = await import('ws')
          const wss = new WebSocketServer({ noServer: true })
          wss.handleUpgrade(req, socket, head, (ws) => {
            const attached = ctx.ptyManager.attachWebSocket(ptyId, ws)
            if (!attached) {
              ws.send(JSON.stringify({ type: 'error', message: 'Terminal not found' }))
              ws.close(1008, 'Terminal not found')
            }
          })
          wss.close()
        } catch (err) {
          console.error('[c0de-hono-api] ws upgrade error:', err)
          socket.destroy()
        }
      })

      server.httpServer?.on('close', () => {
        void closeDev?.()
      })
    },
    transformIndexHtml: {
      order: 'pre',
      handler: async (_html, ctx) => {
        try {
          const dev = await ctx.server.ssrLoadModule(path.resolve(__dirname, 'src/server/dev.ts'))
          const srvCtx = await dev.getDevCtx()
          if (!srvCtx?.authToken) return []
          return [
            {
              tag: 'script',
              children: `window.__C0DE_AUTH_TOKEN__=${JSON.stringify(srvCtx.authToken)};`,
              injectTo: 'head',
            },
          ]
        } catch {
          return []
        }
      },
    },
  }
}

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src/web'),
      '@shared': path.resolve(__dirname, 'src/shared'),
    },
  },
  plugins: [
    react({ exclude: ['node_modules/**'] }),
    wyw({
      sourceMap: process.env.NODE_ENV !== 'production',
      displayName: process.env.NODE_ENV !== 'production',
      exclude: ['node_modules/**'],
    }),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      devOptions: { enabled: true },
      manifest: {
        name: 'c0de-agent',
        short_name: 'c0de',
        description: 'AI Coding Assistant',
        theme_color: '#1a1a2e',
        background_color: '#1a1a2e',
        display: 'standalone',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
        runtimeCaching: [
          {
            urlPattern: /\.[0-9a-f]{8,}\./,
            handler: 'CacheFirst',
            options: {
              cacheName: 'static-assets',
              expiration: { maxEntries: 500, maxAgeSeconds: 7 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
    honoApiPlugin(),
  ],
  server: {
    port: 3020,
    host: true,
  },
  ssr: {
    noExternal: ['hono'],
  },
  build: {
    outDir: path.resolve(__dirname, 'dist-web'),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        assetFileNames: 'assets/[name].[hash][extname]',
        chunkFileNames: 'assets/[name].[hash].js',
        entryFileNames: 'assets/[name].[hash].js',
        codeSplitting: {
          groups: [
            { name: 'react-query', test: /node_modules[/]@tanstack[/]/, priority: 20 },
            { name: 'react-router', test: /node_modules[/]react-router/, priority: 20 },
            { name: 'linaria', test: /node_modules[/](@linaria|@wyw-in-js)[/]/, priority: 20 },
            { name: 'react', test: /node_modules[/](react|react-dom|scheduler)[/]/, priority: 20 },
          ],
        },
      },
    },
  },
})
