import type { JSX } from 'react';
import { Route, Routes } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { AdminEventDetailPage } from '../pages/AdminEventDetailPage';
import { AdminEventFormPage } from '../pages/AdminEventFormPage';
import { AdminEventsPage } from '../pages/AdminEventsPage';
import { EventDetailPage } from '../pages/EventDetailPage';
import { EventsPage } from '../pages/EventsPage';
import { HomePage } from '../pages/HomePage';
import { LoginPage } from '../pages/LoginPage';
import { MyTicketsPage } from '../pages/MyTicketsPage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { RegisterPage } from '../pages/RegisterPage';
import { UnauthorizedPage } from '../pages/UnauthorizedPage';
import { AdminRoute } from './AdminRoute';
import { CustomerRoute } from './CustomerRoute';
import { PublicOnlyRoute } from './PublicOnlyRoute';

/**
 * Single declarative router defining all public, authenticated, admin, and fallback SPA routes.
 */
export const AppRouter = (): JSX.Element => (
  <Routes>
    <Route element={<AppShell />}>
      <Route path="/" element={<HomePage />} />

      <Route element={<PublicOnlyRoute />}>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
      </Route>

      <Route element={<CustomerRoute />}>
        <Route path="/events" element={<EventsPage />} />
        <Route path="/events/:id" element={<EventDetailPage />} />
        <Route path="/tickets" element={<MyTicketsPage />} />
      </Route>

      <Route element={<AdminRoute />}>
        <Route path="/admin" element={<AdminEventsPage />} />
        <Route path="/admin/new" element={<AdminEventFormPage />} />
        <Route path="/admin/events/:id" element={<AdminEventDetailPage />} />
        <Route path="/admin/events/:id/edit" element={<AdminEventFormPage />} />
      </Route>

      <Route path="/unauthorized" element={<UnauthorizedPage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Route>
  </Routes>
);
