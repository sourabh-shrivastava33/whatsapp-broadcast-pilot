import React, { Suspense } from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { useAuth, AuthProvider } from './contexts/AuthContext'
import ErrorBoundary from './components/ErrorBoundary'
import { ToastHost } from './crm/lib'
import './crm/crm.css'

// CRM (mobile-first)
const Today = React.lazy(() => import('./crm/pages/Today'))
const Leads = React.lazy(() => import('./crm/pages/Leads'))
const LeadDetail = React.lazy(() => import('./crm/pages/LeadDetail'))
const Pipeline = React.lazy(() => import('./crm/pages/Pipeline'))
const Chats = React.lazy(() => import('./crm/pages/Chats'))
const Tasks = React.lazy(() => import('./crm/pages/Tasks'))
const Projects = React.lazy(() => import('./crm/pages/Projects'))
const ProjectDetail = React.lazy(() => import('./crm/pages/Projects').then((m) => ({ default: m.ProjectDetail })))
const Reports = React.lazy(() => import('./crm/pages/Reports'))
const Import = React.lazy(() => import('./crm/pages/Import'))
const Team = React.lazy(() => import('./crm/pages/Team'))
const Integrations = React.lazy(() => import('./crm/pages/Integrations'))
const Settings = React.lazy(() => import('./crm/pages/Settings'))
const Billing = React.lazy(() => import('./crm/pages/Billing'))
const Setup = React.lazy(() => import('./crm/pages/Setup'))
const More = React.lazy(() => import('./crm/Shell').then((m) => ({ default: m.More })))
const NoWorkspace = React.lazy(() => import('./crm/pages/NoWorkspace'))

// Public
const Landing = React.lazy(() => import('./crm/public/Public').then((m) => ({ default: m.Landing })))
const Pricing = React.lazy(() => import('./crm/public/Public').then((m) => ({ default: m.Pricing })))
const PublicProject = React.lazy(() => import('./crm/public/Public').then((m) => ({ default: m.PublicProject })))
const PublicFormPage = React.lazy(() => import('./crm/public/Public').then((m) => ({ default: m.PublicFormPage })))
const Join = React.lazy(() => import('./crm/public/Public').then((m) => ({ default: m.Join })))
const Login = React.lazy(() => import('./crm/public/Auth').then((m) => ({ default: m.Login })))
const Register = React.lazy(() => import('./crm/public/Auth').then((m) => ({ default: m.Register })))
const ForgotPassword = React.lazy(() => import('./crm/public/Auth').then((m) => ({ default: m.ForgotPassword })))
const ResetPassword = React.lazy(() => import('./crm/public/Auth').then((m) => ({ default: m.ResetPassword })))
const VerifyEmail = React.lazy(() => import('./crm/public/Auth').then((m) => ({ default: m.VerifyEmail })))

// Legacy WhatsApp tools (templates, broadcasts, numbers), kept working under the old dark UI.
const LegacyDashboard = React.lazy(() => import('./pages/Dashboard'))
const Accounts = React.lazy(() => import('./pages/Accounts'))
const AccountHealth = React.lazy(() => import('./pages/AccountHealth'))
const Templates = React.lazy(() => import('./pages/Templates'))
const TemplateBuilder = React.lazy(() => import('./pages/TemplateBuilder'))
const Broadcast = React.lazy(() => import('./pages/Broadcast'))
const BroadcastDetail = React.lazy(() => import('./pages/BroadcastDetail'))
const Compliance = React.lazy(() => import('./pages/Compliance'))
const Webhooks = React.lazy(() => import('./pages/Webhooks'))
const MediaLibrary = React.lazy(() => import('./pages/MediaLibrary'))

const Loader = () => <div className="crm center" style={{ minHeight: '100vh' }}><div className="spinner" aria-label="Loading" /></div>

function RequireAuth({ children }) {
  const { user, loading, workspaces, activeWorkspace } = useAuth()
  const loc = useLocation()
  if (loading) return <Loader />
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />
  if (!workspaces.length || !activeWorkspace) return <NoWorkspace />
  return children
}

const LegacyShell = React.lazy(() => import('./LegacyShell'))
function Legacy({ children }) {
  return <RequireAuth><LegacyShell>{children}</LegacyShell></RequireAuth>
}

function Home() {
  const { user, loading } = useAuth()
  if (loading) return <Loader />
  return user ? <Navigate to="/today" replace /> : <Landing />
}

const app = (el) => <RequireAuth>{el}</RequireAuth>
const legacy = (el) => <Legacy>{el}</Legacy>

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <ToastHost>
          <Suspense fallback={<Loader />}>
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/pricing" element={<Pricing />} />
              <Route path="/p/:slug" element={<PublicProject />} />
              <Route path="/f/:token" element={<PublicFormPage />} />
              <Route path="/join/:token" element={<Join />} />
              <Route path="/login" element={<Login />} />
              <Route path="/register" element={<Register />} />
              <Route path="/forgot-password" element={<ForgotPassword />} />
              <Route path="/reset-password" element={<ResetPassword />} />
              <Route path="/verify-email" element={<VerifyEmail />} />
              <Route path="/auth/login" element={<Navigate to="/login" replace />} />
              <Route path="/auth/register" element={<Navigate to="/register" replace />} />

              <Route path="/today" element={app(<Today />)} />
              <Route path="/setup" element={app(<Setup />)} />
              <Route path="/leads" element={app(<Leads />)} />
              <Route path="/leads/:id" element={app(<LeadDetail />)} />
              <Route path="/pipeline" element={app(<Pipeline />)} />
              <Route path="/chats" element={app(<Chats />)} />
              <Route path="/chats/:id" element={app(<Chats />)} />
              <Route path="/tasks" element={app(<Tasks />)} />
              <Route path="/projects" element={app(<Projects />)} />
              <Route path="/projects/:id" element={app(<ProjectDetail />)} />
              <Route path="/reports" element={app(<Reports />)} />
              <Route path="/import" element={app(<Import />)} />
              <Route path="/team" element={app(<Team />)} />
              <Route path="/integrations" element={app(<Integrations />)} />
              <Route path="/settings" element={app(<Settings />)} />
              <Route path="/billing" element={app(<Billing />)} />
              <Route path="/more" element={app(<More />)} />

              <Route path="/wa" element={legacy(<LegacyDashboard />)} />
              <Route path="/accounts" element={legacy(<Accounts />)} />
              <Route path="/health" element={legacy(<AccountHealth />)} />
              <Route path="/templates" element={legacy(<Templates />)} />
              <Route path="/templates/new" element={legacy(<TemplateBuilder />)} />
              <Route path="/templates/:id/edit" element={legacy(<TemplateBuilder />)} />
              <Route path="/broadcast" element={legacy(<Broadcast />)} />
              <Route path="/broadcast/:id" element={legacy(<BroadcastDetail />)} />
              <Route path="/compliance" element={legacy(<Compliance />)} />
              <Route path="/webhooks" element={legacy(<Webhooks />)} />
              <Route path="/media" element={legacy(<MediaLibrary />)} />
              <Route path="/inbox" element={<Navigate to="/chats" replace />} />
              <Route path="/contacts" element={<Navigate to="/leads" replace />} />

              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
        </ToastHost>
      </AuthProvider>
    </ErrorBoundary>
  )
}

function NotFound() {
  return (
    <div className="crm-public auth-wrap">
      <h1>Page not found</h1>
      <p className="muted">The link may be old or mistyped.</p>
      <a className="btn primary" href="/">Go home</a>
    </div>
  )
}
