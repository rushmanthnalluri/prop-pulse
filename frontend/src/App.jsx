/** Router: Overview / Valuation / Market / Model Insights / Model Health /
 *  the guided ML Workbench (/workflow/*) inside the sidebar shell. Market (leaflet) and Model Insights (recharts)
 *  are lazy-loaded so the landing bundle stays small; every route is wrapped
 *  in a per-route ErrorBoundary so a failed chunk or a render-time contract
 *  drift never white-screens the app — including Layout itself and the
 *  catch-all (AUDIT §3.2 / §5.6). The ToastProvider sits inside the router,
 *  above Layout, so every page can useToast() (SPEC §7.3). /insights and
 *  /properties are alias redirects to the canonical /model and /market so
 *  stale deep links and guessed URLs land on the right pages instead of
 *  the 404. */
import { lazy, Suspense } from 'react'
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router'
import Layout from './components/Layout'
import ErrorBoundary from './components/ErrorBoundary'
import { ToastProvider } from './components/Toast'
import { PageSkeleton } from './components/StateView'
import OverviewPage from './pages/Overview'
import ValuationPage from './pages/Valuation'
import NotFoundPage from './pages/NotFound'

const MarketPage = lazy(() => import('./pages/Market'))
const ModelInsightsPage = lazy(() => import('./pages/ModelInsights'))
const HealthPage = lazy(() => import('./pages/Health'))
// Guided ML workbench (WORKFLOW §6.1): one lazy route group; the sidebar in
// Layout owns the stepper, the shell owns gating + the stage pager and lazily
// loads each stage page itself.
const WorkflowShell = lazy(() => import('./pages/workflow/WorkflowShell'))

const guarded = (element) => (
  <ErrorBoundary>
    <Suspense fallback={<PageSkeleton />}>{element}</Suspense>
  </ErrorBoundary>
)

const router = createBrowserRouter([
  {
    path: '/',
    element: (
      <ErrorBoundary>
        <ToastProvider>
          <Layout />
        </ToastProvider>
      </ErrorBoundary>
    ),
    children: [
      { index: true, element: <ErrorBoundary><OverviewPage /></ErrorBoundary> },
      { path: 'valuation', element: <ErrorBoundary><ValuationPage /></ErrorBoundary> },
      { path: 'market', element: guarded(<MarketPage />) },
      { path: 'model', element: guarded(<ModelInsightsPage />) },
      { path: 'health', element: guarded(<HealthPage />) },
      { path: 'workflow/*', element: guarded(<WorkflowShell />) },
      { path: 'insights', element: <Navigate to="/model" replace /> },
      { path: 'properties', element: <Navigate to="/market" replace /> },
      { path: '*', element: <ErrorBoundary><NotFoundPage /></ErrorBoundary> },
    ],
  },
])

export default function App() {
  return <RouterProvider router={router} />
}
