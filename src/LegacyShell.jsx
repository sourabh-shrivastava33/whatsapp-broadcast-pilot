import React, { useEffect } from 'react'
import { AppLayout } from './components/layout/AppLayout'
import { AppProviders } from './store/AppProviders'
import './index.css'
import './components/ui/ui.css'

/** Wraps the legacy WhatsApp tools (dark UI). Loaded only when one of those pages is opened. */
export default function LegacyShell({ children }) {
  useEffect(() => {
    document.body.classList.add('legacy-ui')
    return () => document.body.classList.remove('legacy-ui')
  }, [])
  return <AppProviders><AppLayout>{children}</AppLayout></AppProviders>
}
