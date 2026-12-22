import { motion, spacing, typography } from 'haze-ui/tokens'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'haze-ui/styles.css'
import { App } from '@/App.js'
import '@/styles/global.js'

document.documentElement.classList.add(spacing, typography, motion)

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}
