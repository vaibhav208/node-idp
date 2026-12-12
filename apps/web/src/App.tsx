import { Route, Routes } from 'react-router';

import { Shell } from './layout/Shell.tsx';
import { AppsPage } from './pages/AppsPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { NewAppPage } from './pages/NewAppPage.tsx';
import { NotFoundPage } from './pages/NotFoundPage.tsx';
import { ServersPage } from './pages/ServersPage.tsx';

export function App() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<DashboardPage />} />
        <Route path="apps" element={<AppsPage />} />
        <Route path="apps/new" element={<NewAppPage />} />
        <Route path="servers" element={<ServersPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
