import { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';

// Separate bundles: someone opening an invite on a phone never downloads the cockpit or its 3D globe.
const CockpitPage = lazy(() => import('./pages/CockpitPage').then((m) => ({ default: m.CockpitPage })));
const IncidentPage = lazy(() => import('./incident/pages/IncidentPage').then((m) => ({ default: m.IncidentPage })));
const ReviewPage = lazy(() => import('./incident/pages/ReviewPage').then((m) => ({ default: m.ReviewPage })));

export function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<p style={{ padding: 24, font: '16px system-ui', color: '#b9c0ca' }}>Opening…</p>}>
        <Routes>
          <Route path="/" element={<CockpitPage />} />
          <Route path="/i/:inviteToken" element={<IncidentPage />} />
          <Route path="/review/:reviewToken" element={<ReviewPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
