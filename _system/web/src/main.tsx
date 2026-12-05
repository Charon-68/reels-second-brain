import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { GlassStyles, setGlassTempo } from '@/components/liquid-glass'
import App from './App'
import './styles.css'

setGlassTempo('quick')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <GlassStyles />
    <App />
  </StrictMode>,
)
